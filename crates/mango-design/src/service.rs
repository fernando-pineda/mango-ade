use std::path::Path;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use mango_daemon::{Caller, EventSink, Service};
use tokio::sync::broadcast;

use crate::family::{
    AssetData, Design, DesignError, DesignEvent, DesignRequest, DesignResponse, JourneyId,
};
use crate::store::Store;

const EVENT_CAPACITY: usize = 256;

pub struct DesignService {
    state: Arc<State>,
}

struct State {
    store: Result<Store, DesignError>,
    events: broadcast::Sender<DesignEvent>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|elapsed| u64::try_from(elapsed.as_millis()).ok())
        .unwrap_or_default()
}

impl DesignService {
    pub fn open(dir: &Path) -> Self {
        let store = Store::open(dir);
        if let Err(error) = &store {
            eprintln!("mango design is unavailable: {error}");
        }
        let (events, _) = broadcast::channel(EVENT_CAPACITY);
        Self {
            state: Arc::new(State { store, events }),
        }
    }

    fn watch(&self, journey: Option<JourneyId>, events: EventSink<Design>) -> DesignResponse {
        let mut receiver = self.state.events.subscribe();
        tokio::spawn(async move {
            loop {
                let event = tokio::select! {
                    () = events.closed() => return,
                    received = receiver.recv() => match received {
                        Ok(event) if event.concerns(journey) => event,
                        Ok(_) => continue,
                        Err(broadcast::error::RecvError::Lagged(_)) => DesignEvent::Resync,
                        Err(broadcast::error::RecvError::Closed) => return,
                    },
                };
                if events.send(event).await.is_err() {
                    return;
                }
            }
        });
        DesignResponse::Done
    }
}

impl Service for DesignService {
    type Family = Design;

    async fn handle(&self, request: DesignRequest, events: EventSink<Design>) -> DesignResponse {
        if let DesignRequest::Watch(journey) = request {
            return self.watch(journey, events);
        }
        let state = self.state.clone();
        match tokio::task::spawn_blocking(move || state.respond(request)).await {
            Ok(response) => response,
            Err(error) => DesignResponse::Error(DesignError::Storage(error.to_string())),
        }
    }

    fn authorize(&self, caller: Caller, request: &DesignRequest) -> Result<(), String> {
        match (caller, request.claimed_bot()) {
            (Caller::Owner, _) => Ok(()),
            _ if request.claims_owner() => {
                Err("only the owner may write or remove owner review comments".to_owned())
            }
            (Caller::Bot(bot), Some(claimed)) if bot.0 != claimed => {
                Err(format!("agent {} must act on journeys as itself", bot.0))
            }
            (Caller::Session(_), Some(claimed)) => Err(format!(
                "only agent {claimed} or the owner may act as agent {claimed}"
            )),
            _ => Ok(()),
        }
    }
}

impl State {
    fn store(&self) -> Result<&Store, DesignError> {
        self.store.as_ref().map_err(Clone::clone)
    }

    fn emit(&self, event: DesignEvent) {
        let _ = self.events.send(event);
    }

    fn journey_changed(&self, journey: JourneyId) -> Result<(), DesignError> {
        self.emit(DesignEvent::JourneyUpdated(self.store()?.summary(journey)?));
        Ok(())
    }

    fn respond(&self, request: DesignRequest) -> DesignResponse {
        self.dispatch(request).unwrap_or_else(DesignResponse::Error)
    }

    fn dispatch(&self, request: DesignRequest) -> Result<DesignResponse, DesignError> {
        let store = self.store()?;
        let now = now_ms();
        Ok(match request {
            DesignRequest::ListJourneys => DesignResponse::Journeys(store.journeys()?),
            DesignRequest::GetJourney(journey) => DesignResponse::Journey(store.journey(journey)?),
            DesignRequest::CreateJourney(spec) => {
                let journey = store.create(&spec, now)?;
                self.emit(DesignEvent::JourneyCreated(store.summary(journey.id)?));
                DesignResponse::Journey(journey)
            }
            DesignRequest::UpdateJourney { journey, patch } => {
                let journey = store.update(journey, patch, now)?;
                self.journey_changed(journey.id)?;
                DesignResponse::Journey(journey)
            }
            DesignRequest::DeleteJourney(journey) => {
                store.delete(journey, now)?;
                self.emit(DesignEvent::JourneyDeleted(journey));
                DesignResponse::Done
            }
            DesignRequest::PutAsset { bytes } => {
                DesignResponse::Asset(store.put_asset(&bytes, now)?)
            }
            DesignRequest::GetAsset { journey, asset } => {
                let (asset, bytes) = store.asset(journey, &asset)?;
                DesignResponse::AssetData(AssetData { asset, bytes })
            }
            DesignRequest::ListComments(journey) => {
                DesignResponse::Comments(store.comments(journey)?)
            }
            DesignRequest::AddComment { journey, comment } => {
                let comment = store.add_comment(journey, comment, now)?;
                self.emit(DesignEvent::CommentAdded(comment.clone()));
                self.journey_changed(journey)?;
                DesignResponse::Comment(comment)
            }
            DesignRequest::ReplyComment {
                journey,
                comment,
                author,
                author_bot_id,
                body,
            } => {
                let comment = store.reply(journey, comment, author, author_bot_id, &body, now)?;
                self.emit(DesignEvent::CommentUpdated(comment.clone()));
                DesignResponse::Comment(comment)
            }
            DesignRequest::ResolveComment {
                journey,
                comment,
                resolved,
            } => {
                let comment = store.resolve(journey, comment, resolved, now)?;
                self.emit(DesignEvent::CommentResolved(comment.clone()));
                self.journey_changed(journey)?;
                DesignResponse::Comment(comment)
            }
            DesignRequest::DeleteComment { journey, comment } => {
                store.delete_comment(journey, comment)?;
                self.emit(DesignEvent::CommentDeleted { journey, comment });
                self.journey_changed(journey)?;
                DesignResponse::Done
            }
            DesignRequest::MarkDelivered { journey, comment } => {
                let comment = store.mark_delivered(journey, comment, now)?;
                self.emit(DesignEvent::CommentUpdated(comment.clone()));
                DesignResponse::Comment(comment)
            }
            DesignRequest::Watch(_) => DesignResponse::Done,
        })
    }
}

#[cfg(test)]
mod tests {
    use mango_protocol::bots::BotId;
    use mango_protocol::session::SessionId;

    use super::*;
    use crate::family::{JourneyPatch, NewComment};

    fn retarget(bot: u64) -> DesignRequest {
        DesignRequest::UpdateJourney {
            journey: JourneyId(1),
            patch: JourneyPatch {
                author_bot_id: Some(bot),
                ..JourneyPatch::default()
            },
        }
    }

    #[test]
    fn agents_act_on_journeys_only_as_themselves() {
        let dir =
            std::env::temp_dir().join(format!("mango-design-authorize-{}", std::process::id()));
        let service = DesignService::open(&dir);
        let bot = Caller::Bot(BotId(3));
        assert_eq!(service.authorize(bot, &retarget(3)), Ok(()));
        assert!(service.authorize(bot, &retarget(4)).is_err());
        assert!(
            service
                .authorize(Caller::Session(SessionId(7)), &retarget(3))
                .is_err()
        );
        assert_eq!(service.authorize(Caller::Owner, &retarget(4)), Ok(()));
        let reply_as_other = DesignRequest::AddComment {
            journey: JourneyId(1),
            comment: NewComment {
                target_node_ids: vec!["welcome".to_owned()],
                pin: None,
                theme: None,
                author: crate::family::CommentAuthor::Agent,
                author_bot_id: Some(9),
                body: "done".to_owned(),
            },
        };
        assert!(service.authorize(bot, &reply_as_other).is_err());
        assert_eq!(
            service.authorize(Caller::Session(SessionId(7)), &DesignRequest::ListJourneys),
            Ok(())
        );
        let _ = std::fs::remove_dir_all(dir);
    }
}
