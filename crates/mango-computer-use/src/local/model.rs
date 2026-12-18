use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

const REMEMBERED: usize = 64;

#[derive(Debug, Clone, thiserror::Error, PartialEq, Eq)]
pub enum ModelError {
    #[error("the local model is not reachable: {0}")]
    Unreachable(String),
    #[error("the local model answered {status}: {body}")]
    Status { status: u16, body: String },
    #[error("the local model answer could not be read: {0}")]
    Malformed(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum Lane {
    #[default]
    Orders,
    Screens,
}

impl Lane {
    pub const ALL: [Self; 2] = [Self::Orders, Self::Screens];
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Question {
    pub lane: Lane,
    pub system: String,
    pub user: String,
    pub max_tokens: u32,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Generated {
    pub text: String,
    pub tokens: u32,
    pub tokens_per_sec: Option<f64>,
    pub server_ms: Option<f64>,
    pub read: u32,
    pub reused: u32,
}

#[async_trait::async_trait]
pub trait LocalModel: Send + Sync + 'static {
    async fn complete(&self, question: &Question) -> Result<Generated, ModelError>;

    async fn warm(&self, lane: Lane, system: &str, user: &str) -> Result<(), ModelError> {
        let _ = (lane, system, user);
        Ok(())
    }
}

#[async_trait::async_trait]
impl<M: LocalModel + ?Sized> LocalModel for Arc<M> {
    async fn complete(&self, question: &Question) -> Result<Generated, ModelError> {
        (**self).complete(question).await
    }

    async fn warm(&self, lane: Lane, system: &str, user: &str) -> Result<(), ModelError> {
        (**self).warm(lane, system, user).await
    }
}

#[derive(Debug, Default)]
struct Answers {
    known: HashMap<Question, String>,
    order: VecDeque<Question>,
}

impl Answers {
    fn keep(&mut self, question: &Question, text: &str) {
        if self
            .known
            .insert(question.clone(), text.to_owned())
            .is_none()
        {
            self.order.push_back(question.clone());
        }
        while self.order.len() > REMEMBERED {
            if let Some(oldest) = self.order.pop_front() {
                self.known.remove(&oldest);
            }
        }
    }
}

#[derive(Debug)]
pub struct Remembering<M> {
    model: M,
    answers: Mutex<Answers>,
}

impl<M> Remembering<M> {
    pub fn new(model: M) -> Self {
        Self {
            model,
            answers: Mutex::default(),
        }
    }

    fn answers(&self) -> MutexGuard<'_, Answers> {
        self.answers.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[async_trait::async_trait]
impl<M: LocalModel> LocalModel for Remembering<M> {
    async fn complete(&self, question: &Question) -> Result<Generated, ModelError> {
        let known = self.answers().known.get(question).cloned();
        if let Some(text) = known {
            return Ok(Generated {
                text,
                server_ms: Some(0.0),
                ..Generated::default()
            });
        }
        let generated = self.model.complete(question).await?;
        self.answers().keep(question, &generated.text);
        Ok(generated)
    }

    async fn warm(&self, lane: Lane, system: &str, user: &str) -> Result<(), ModelError> {
        self.model.warm(lane, system, user).await
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU32, Ordering};

    use super::*;

    #[derive(Default)]
    struct Counting(AtomicU32);

    #[async_trait::async_trait]
    impl LocalModel for Counting {
        async fn complete(&self, question: &Question) -> Result<Generated, ModelError> {
            let asked = self.0.fetch_add(1, Ordering::SeqCst);
            if question.user == "broken" {
                return Err(ModelError::Unreachable("down".into()));
            }
            Ok(Generated {
                text: format!("{} {asked}", question.user),
                tokens: 3,
                server_ms: Some(120.0),
                ..Generated::default()
            })
        }
    }

    fn question(user: &str) -> Question {
        Question {
            lane: Lane::Orders,
            system: "rules".into(),
            user: user.into(),
            max_tokens: 64,
        }
    }

    #[tokio::test]
    async fn the_same_question_is_answered_from_memory() {
        let model = Remembering::new(Counting::default());
        let first = model.complete(&question("pausa")).await.unwrap();
        assert_eq!((first.text.as_str(), first.tokens), ("pausa 0", 3));
        let again = model.complete(&question("pausa")).await.unwrap();
        assert_eq!(again.text, "pausa 0");
        assert_eq!((again.tokens, again.server_ms), (0, Some(0.0)));
        let other = model.complete(&question("siguiente")).await.unwrap();
        assert_eq!(other.text, "siguiente 1");
        let longer = Question {
            max_tokens: 220,
            ..question("pausa")
        };
        assert_eq!(model.complete(&longer).await.unwrap().text, "pausa 2");
    }

    #[tokio::test]
    async fn a_shared_model_can_be_remembered_too() {
        let shared = Arc::new(Counting::default());
        let model = Remembering::new(shared.clone());
        model.complete(&question("pausa")).await.unwrap();
        model.complete(&question("pausa")).await.unwrap();
        assert_eq!(shared.0.load(Ordering::SeqCst), 1);
        assert!(model.warm(Lane::Screens, "rules", "screen").await.is_ok());
    }

    #[tokio::test]
    async fn failures_and_old_answers_are_not_kept() {
        let model = Remembering::new(Counting::default());
        assert!(model.complete(&question("broken")).await.is_err());
        assert!(model.complete(&question("broken")).await.is_err());
        assert_eq!(model.model.0.load(Ordering::SeqCst), 2);
        for index in 0..=REMEMBERED {
            model
                .complete(&question(&format!("orden {index}")))
                .await
                .unwrap();
        }
        let asked = model.model.0.load(Ordering::SeqCst);
        model.complete(&question("orden 0")).await.unwrap();
        assert_eq!(model.model.0.load(Ordering::SeqCst), asked + 1);
        model.complete(&question("orden 5")).await.unwrap();
        assert_eq!(model.model.0.load(Ordering::SeqCst), asked + 1);
    }
}
