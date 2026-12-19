use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};

use crate::family::{
    AssetInfo, CommentAuthor, CommentReply, CommentStatus, DesignComment, DesignError, Journey,
    JourneyId, JourneyPatch, JourneySpec, JourneySummary, NewComment, Platform,
};
use crate::image::{self, MAX_ASSET_BYTES};
use crate::layout::{self, Laid};

const SCHEMA: &str = "
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS journeys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    subtitle TEXT,
    platform TEXT NOT NULL,
    author_bot_id INTEGER,
    author_place TEXT,
    screen_count INTEGER NOT NULL,
    spec TEXT NOT NULL,
    journey TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    journey INTEGER NOT NULL REFERENCES journeys (id) ON DELETE CASCADE,
    number INTEGER NOT NULL,
    status TEXT NOT NULL,
    data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS comments_by_journey ON comments (journey, id);
CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY,
    mime TEXT NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    size INTEGER NOT NULL,
    created_at_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS journey_assets (
    journey INTEGER NOT NULL REFERENCES journeys (id) ON DELETE CASCADE,
    asset TEXT NOT NULL,
    PRIMARY KEY (journey, asset)
);
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', '2');
";

pub const MAX_JOURNEYS: usize = 500;
pub const MAX_COMMENTS: usize = 2000;
pub const MAX_BODY: usize = 8000;
pub const MAX_TARGETS: usize = 64;
pub const MAX_REPLIES: usize = 200;
pub const MAX_ASSETS: usize = 5000;
const ORPHAN_AGE_MS: u64 = 60 * 60 * 1000;
const SUMMARY_COLUMNS: &str = "id, title, subtitle, platform, author_bot_id, author_place, screen_count, (SELECT COUNT(*) FROM comments WHERE comments.journey = journeys.id AND comments.status = 'open'), created_at_ms, updated_at_ms";

pub(crate) struct Store {
    connection: Mutex<Connection>,
    assets: PathBuf,
}

pub(crate) fn storage(error: impl std::fmt::Display) -> DesignError {
    DesignError::Storage(error.to_string())
}

fn json<T: serde::Serialize>(value: &T) -> Result<String, DesignError> {
    serde_json::to_string(value).map_err(storage)
}

fn parse<T: serde::de::DeserializeOwned>(text: &str) -> Result<T, DesignError> {
    serde_json::from_str(text).map_err(storage)
}

fn platform_text(platform: Platform) -> &'static str {
    match platform {
        Platform::DesktopWeb => "desktop-web",
        Platform::Mobile => "mobile",
    }
}

fn summary_row(row: &Row<'_>) -> rusqlite::Result<JourneySummary> {
    let platform: String = row.get(3)?;
    Ok(JourneySummary {
        id: JourneyId(row.get(0)?),
        title: row.get(1)?,
        subtitle: row.get(2)?,
        platform: if platform == "mobile" {
            Platform::Mobile
        } else {
            Platform::DesktopWeb
        },
        author_bot_id: row.get(4)?,
        author_place: row.get(5)?,
        screen_count: row.get(6)?,
        open_comments: row.get(7)?,
        created_at_ms: row.get(8)?,
        updated_at_ms: row.get(9)?,
    })
}

fn asset_row(row: &Row<'_>) -> rusqlite::Result<AssetInfo> {
    Ok(AssetInfo {
        id: row.get(0)?,
        mime: row.get(1)?,
        width: row.get(2)?,
        height: row.get(3)?,
        size: row.get(4)?,
    })
}

fn body(value: &str) -> Result<String, DesignError> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.chars().count() > MAX_BODY {
        return Err(DesignError::Invalid(
            "a comment needs text of at most 8000 characters".to_owned(),
        ));
    }
    Ok(trimmed.to_owned())
}

fn journey_platform(spec: &JourneySpec, laid: &Laid) -> Platform {
    spec.platform.unwrap_or_else(|| {
        let mobile = laid
            .screens
            .values()
            .filter(|screen| layout::platform_of(screen, None) == Platform::Mobile)
            .count();
        if mobile * 2 > laid.screens.len() {
            Platform::Mobile
        } else {
            Platform::DesktopWeb
        }
    })
}

fn node_ids(journey: &Journey) -> BTreeSet<&str> {
    journey
        .graph
        .nodes
        .iter()
        .chain(journey.branches.iter().flat_map(|branch| &branch.nodes))
        .map(|node| node.id.as_str())
        .collect()
}

pub(crate) fn apply(spec: &mut JourneySpec, patch: JourneyPatch) {
    if let Some(title) = patch.title {
        spec.title = title;
    }
    if let Some(subtitle) = patch.subtitle {
        spec.subtitle = Some(subtitle).filter(|subtitle| !subtitle.trim().is_empty());
    }
    if let Some(platform) = patch.platform {
        spec.platform = Some(platform);
    }
    if let Some(bot) = patch.author_bot_id {
        spec.author_bot_id = Some(bot);
    }
    if let Some(place) = patch.author_place {
        spec.author_place = Some(place).filter(|place| !place.is_empty());
    }
    for key in &patch.remove_screens {
        spec.screens.remove(key);
    }
    if let Some(screens) = patch.screens {
        spec.screens.extend(screens);
    }
    if let Some(nodes) = patch.nodes {
        spec.nodes = nodes;
        spec.edges = patch.edges;
    } else if patch.edges.is_some() {
        spec.edges = patch.edges;
    }
    if let Some(branches) = patch.branches {
        spec.branches = branches;
    }
}

impl Store {
    pub(crate) fn open(dir: &Path) -> Result<Self, DesignError> {
        fs::create_dir_all(dir).map_err(storage)?;
        let assets = dir.join("journey-assets");
        fs::create_dir_all(&assets).map_err(storage)?;
        let connection = Connection::open(dir.join("journeys.sqlite3")).map_err(storage)?;
        connection.execute_batch(SCHEMA).map_err(storage)?;
        Ok(Self {
            connection: Mutex::new(connection),
            assets,
        })
    }

    fn lock(&self) -> MutexGuard<'_, Connection> {
        self.connection
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    fn asset_path(&self, id: &str) -> PathBuf {
        self.assets.join(id)
    }

    pub(crate) fn journeys(&self) -> Result<Vec<JourneySummary>, DesignError> {
        let connection = self.lock();
        let mut statement = connection
            .prepare(&format!(
                "SELECT {SUMMARY_COLUMNS} FROM journeys ORDER BY updated_at_ms DESC, id DESC"
            ))
            .map_err(storage)?;
        statement
            .query_map([], summary_row)
            .map_err(storage)?
            .collect::<Result<_, _>>()
            .map_err(storage)
    }

    fn summary_in(connection: &Connection, id: JourneyId) -> Result<JourneySummary, DesignError> {
        connection
            .query_row(
                &format!("SELECT {SUMMARY_COLUMNS} FROM journeys WHERE id = ?1"),
                [id.0],
                summary_row,
            )
            .optional()
            .map_err(storage)?
            .ok_or(DesignError::UnknownJourney(id))
    }

    pub(crate) fn summary(&self, id: JourneyId) -> Result<JourneySummary, DesignError> {
        Self::summary_in(&self.lock(), id)
    }

    fn column(connection: &Connection, id: JourneyId, column: &str) -> Result<String, DesignError> {
        connection
            .query_row(
                &format!("SELECT {column} FROM journeys WHERE id = ?1"),
                [id.0],
                |row| row.get(0),
            )
            .optional()
            .map_err(storage)?
            .ok_or(DesignError::UnknownJourney(id))
    }

    fn known(connection: &Connection, id: JourneyId) -> Result<(), DesignError> {
        connection
            .query_row("SELECT 1 FROM journeys WHERE id = ?1", [id.0], |_| Ok(()))
            .optional()
            .map_err(storage)?
            .ok_or(DesignError::UnknownJourney(id))
    }

    pub(crate) fn journey(&self, id: JourneyId) -> Result<Journey, DesignError> {
        parse(&Self::column(&self.lock(), id, "journey")?)
    }

    fn info_in(connection: &Connection, id: &str) -> Result<Option<AssetInfo>, DesignError> {
        connection
            .query_row(
                "SELECT id, mime, width, height, size FROM assets WHERE id = ?1",
                [id],
                asset_row,
            )
            .optional()
            .map_err(storage)
    }

    fn lay_out(connection: &Connection, spec: &JourneySpec) -> Result<Laid, DesignError> {
        let mut known = BTreeMap::new();
        for screen in spec.screens.values() {
            for variant in [&screen.variants.light, &screen.variants.dark]
                .into_iter()
                .flatten()
            {
                if image::is_asset_id(&variant.asset)
                    && !known.contains_key(&variant.asset)
                    && let Some(info) = Self::info_in(connection, &variant.asset)?
                {
                    known.insert(variant.asset.clone(), info);
                }
            }
        }
        layout::lay_out(spec, |id| known.get(id).cloned())
    }

    fn write(
        transaction: &Transaction<'_>,
        id: JourneyId,
        spec: &JourneySpec,
        laid: Laid,
        created_at_ms: u64,
        now: u64,
    ) -> Result<Journey, DesignError> {
        let journey = Journey {
            id,
            title: spec.title.trim().to_owned(),
            subtitle: spec.subtitle.clone(),
            platform: journey_platform(spec, &laid),
            author_bot_id: spec.author_bot_id,
            author_place: spec.author_place.clone(),
            screens: laid.screens,
            graph: laid.graph,
            branches: laid.branches,
            created_at_ms,
            updated_at_ms: now,
        };
        transaction
            .execute(
                "UPDATE journeys SET title = ?2, subtitle = ?3, platform = ?4, author_bot_id = ?5, author_place = ?6, screen_count = ?7, spec = ?8, journey = ?9, updated_at_ms = ?10 WHERE id = ?1",
                params![
                    id.0,
                    journey.title,
                    journey.subtitle,
                    platform_text(journey.platform),
                    journey.author_bot_id,
                    journey.author_place,
                    journey.screens.len(),
                    json(spec)?,
                    json(&journey)?,
                    now
                ],
            )
            .map_err(storage)?;
        transaction
            .execute("DELETE FROM journey_assets WHERE journey = ?1", [id.0])
            .map_err(storage)?;
        for asset in &laid.assets {
            transaction
                .execute(
                    "INSERT INTO journey_assets (journey, asset) VALUES (?1, ?2)",
                    params![id.0, asset],
                )
                .map_err(storage)?;
        }
        Ok(journey)
    }

    pub(crate) fn create(&self, spec: &JourneySpec, now: u64) -> Result<Journey, DesignError> {
        let mut connection = self.lock();
        let count: usize = connection
            .query_row("SELECT COUNT(*) FROM journeys", [], |row| row.get(0))
            .map_err(storage)?;
        if count >= MAX_JOURNEYS {
            return Err(DesignError::Limit(
                "Mango Design keeps at most 500 journeys; delete one first".to_owned(),
            ));
        }
        let laid = Self::lay_out(&connection, spec)?;
        let transaction = connection.transaction().map_err(storage)?;
        transaction
            .execute(
                "INSERT INTO journeys (title, platform, screen_count, spec, journey, created_at_ms, updated_at_ms) VALUES ('', 'desktop-web', 0, '', '', ?1, ?1)",
                [now],
            )
            .map_err(storage)?;
        let id = JourneyId(transaction.last_insert_rowid().cast_unsigned());
        let journey = Self::write(&transaction, id, spec, laid, now, now)?;
        transaction.commit().map_err(storage)?;
        Ok(journey)
    }

    pub(crate) fn update(
        &self,
        id: JourneyId,
        patch: JourneyPatch,
        now: u64,
    ) -> Result<Journey, DesignError> {
        let mut connection = self.lock();
        let mut spec: JourneySpec = parse(&Self::column(&connection, id, "spec")?)?;
        let created_at_ms: u64 = connection
            .query_row(
                "SELECT created_at_ms FROM journeys WHERE id = ?1",
                [id.0],
                |row| row.get(0),
            )
            .map_err(storage)?;
        apply(&mut spec, patch);
        let laid = Self::lay_out(&connection, &spec)?;
        let transaction = connection.transaction().map_err(storage)?;
        let journey = Self::write(&transaction, id, &spec, laid, created_at_ms, now)?;
        transaction.commit().map_err(storage)?;
        drop(connection);
        self.collect(now);
        Ok(journey)
    }

    pub(crate) fn delete(&self, id: JourneyId, now: u64) -> Result<(), DesignError> {
        let deleted = self
            .lock()
            .execute("DELETE FROM journeys WHERE id = ?1", [id.0])
            .map_err(storage)?;
        if deleted == 0 {
            return Err(DesignError::UnknownJourney(id));
        }
        self.collect(now);
        Ok(())
    }

    pub(crate) fn put_asset(&self, bytes: &[u8], now: u64) -> Result<AssetInfo, DesignError> {
        if bytes.len() > MAX_ASSET_BYTES {
            return Err(DesignError::Limit(
                "a screenshot is at most 12 MiB".to_owned(),
            ));
        }
        let image = image::inspect(bytes).ok_or_else(|| {
            DesignError::Invalid("screenshots must be PNG, JPEG or WebP images".to_owned())
        })?;
        let info = AssetInfo {
            id: image::sha256(bytes),
            mime: image.mime.to_owned(),
            width: image.width,
            height: image.height,
            size: bytes.len() as u64,
        };
        let connection = self.lock();
        if Self::info_in(&connection, &info.id)?.is_some() {
            connection
                .execute(
                    "UPDATE assets SET created_at_ms = ?2 WHERE id = ?1",
                    params![info.id, now],
                )
                .map_err(storage)?;
            return Ok(info);
        }
        let count: usize = connection
            .query_row("SELECT COUNT(*) FROM assets", [], |row| row.get(0))
            .map_err(storage)?;
        if count >= MAX_ASSETS {
            return Err(DesignError::Limit(
                "Mango Design keeps at most 5000 screenshots; delete a journey first".to_owned(),
            ));
        }
        let path = self.asset_path(&info.id);
        let partial = path.with_extension("partial");
        fs::write(&partial, bytes).map_err(storage)?;
        fs::rename(&partial, &path).map_err(storage)?;
        connection
            .execute(
                "INSERT INTO assets (id, mime, width, height, size, created_at_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![info.id, info.mime, info.width, info.height, info.size, now],
            )
            .map_err(storage)?;
        Ok(info)
    }

    pub(crate) fn asset(
        &self,
        journey: JourneyId,
        id: &str,
    ) -> Result<(AssetInfo, Vec<u8>), DesignError> {
        if !image::is_asset_id(id) {
            return Err(DesignError::UnknownAsset(id.to_owned()));
        }
        let connection = self.lock();
        Self::known(&connection, journey)?;
        let used: bool = connection
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM journey_assets WHERE journey = ?1 AND asset = ?2)",
                params![journey.0, id],
                |row| row.get(0),
            )
            .map_err(storage)?;
        let info = Self::info_in(&connection, id)?
            .filter(|_| used)
            .ok_or_else(|| DesignError::UnknownAsset(id.to_owned()))?;
        drop(connection);
        let bytes = fs::read(self.asset_path(id)).map_err(storage)?;
        Ok((info, bytes))
    }

    fn collect(&self, now: u64) {
        let connection = self.lock();
        let orphans = connection
            .prepare("SELECT id FROM assets WHERE created_at_ms < ?1 AND id NOT IN (SELECT asset FROM journey_assets)")
            .and_then(|mut statement| {
                statement
                    .query_map([now.saturating_sub(ORPHAN_AGE_MS)], |row| row.get(0))?
                    .collect::<Result<Vec<String>, _>>()
            });
        let orphans = match orphans {
            Ok(orphans) => orphans,
            Err(error) => {
                eprintln!("cannot list unused design screenshots: {error}");
                return;
            }
        };
        for orphan in &orphans {
            match fs::remove_file(self.asset_path(orphan)) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => {
                    eprintln!("cannot remove design screenshot {orphan}: {error}");
                    continue;
                }
            }
            if let Err(error) = connection.execute("DELETE FROM assets WHERE id = ?1", [orphan]) {
                eprintln!("cannot forget design screenshot {orphan}: {error}");
            }
        }
    }

    pub(crate) fn comments(&self, journey: JourneyId) -> Result<Vec<DesignComment>, DesignError> {
        let connection = self.lock();
        Self::known(&connection, journey)?;
        let mut statement = connection
            .prepare("SELECT data FROM comments WHERE journey = ?1 ORDER BY id")
            .map_err(storage)?;
        let rows: Vec<String> = statement
            .query_map([journey.0], |row| row.get(0))
            .map_err(storage)?
            .collect::<Result<_, _>>()
            .map_err(storage)?;
        rows.iter().map(|text| parse(text)).collect()
    }

    fn comment_in(
        connection: &Connection,
        journey: JourneyId,
        id: u64,
    ) -> Result<DesignComment, DesignError> {
        let text: String = connection
            .query_row(
                "SELECT data FROM comments WHERE journey = ?1 AND id = ?2",
                params![journey.0, id],
                |row| row.get(0),
            )
            .optional()
            .map_err(storage)?
            .ok_or(DesignError::UnknownComment(id))?;
        parse(&text)
    }

    fn save(connection: &Connection, comment: &DesignComment) -> Result<(), DesignError> {
        let status = match comment.status {
            CommentStatus::Open => "open",
            CommentStatus::Resolved => "resolved",
        };
        connection
            .execute(
                "UPDATE comments SET status = ?2, data = ?3 WHERE id = ?1",
                params![comment.id, status, json(comment)?],
            )
            .map_err(storage)?;
        Ok(())
    }

    pub(crate) fn add_comment(
        &self,
        journey_id: JourneyId,
        new: NewComment,
        now: u64,
    ) -> Result<DesignComment, DesignError> {
        let body = body(&new.body)?;
        let journey = self.journey(journey_id)?;
        let nodes = node_ids(&journey);
        let mut targets = Vec::with_capacity(new.target_node_ids.len());
        for target in new.target_node_ids {
            if !nodes.contains(target.as_str()) {
                return Err(DesignError::Invalid(format!(
                    "the journey has no frame {target:?}"
                )));
            }
            if !targets.contains(&target) {
                targets.push(target);
            }
        }
        if targets.is_empty() || targets.len() > MAX_TARGETS {
            return Err(DesignError::Invalid(
                "a comment targets 1 to 64 frames".to_owned(),
            ));
        }
        if let Some(pin) = &new.pin {
            let inside = (0.0..=100.0).contains(&pin.x_pct) && (0.0..=100.0).contains(&pin.y_pct);
            if !inside || !targets.contains(&pin.node_id) {
                return Err(DesignError::Invalid(
                    "a pin sits inside one of the comment's frames (0-100 percent)".to_owned(),
                ));
            }
        }
        let mut connection = self.lock();
        let transaction = connection.transaction().map_err(storage)?;
        let (count, number): (usize, u32) = transaction
            .query_row(
                "SELECT COUNT(*), COALESCE(MAX(number), 0) + 1 FROM comments WHERE journey = ?1",
                [journey_id.0],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(storage)?;
        if count >= MAX_COMMENTS {
            return Err(DesignError::Limit(
                "a journey keeps at most 2000 comments".to_owned(),
            ));
        }
        transaction
            .execute(
                "INSERT INTO comments (journey, number, status, data) VALUES (?1, ?2, 'open', '')",
                params![journey_id.0, number],
            )
            .map_err(storage)?;
        let comment = DesignComment {
            id: transaction.last_insert_rowid().cast_unsigned(),
            journey_id,
            number,
            target_node_ids: targets,
            theme: new.pin.as_ref().map(|pin| pin.theme).or(new.theme),
            pin: new.pin,
            author: new.author,
            author_bot_id: new.author_bot_id,
            body,
            status: CommentStatus::Open,
            replies: Vec::new(),
            delivered_at_ms: None,
            created_at_ms: now,
            updated_at_ms: now,
        };
        Self::save(&transaction, &comment)?;
        transaction.commit().map_err(storage)?;
        Ok(comment)
    }

    fn change(
        &self,
        journey: JourneyId,
        id: u64,
        now: u64,
        change: impl FnOnce(&mut DesignComment) -> Result<(), DesignError>,
    ) -> Result<DesignComment, DesignError> {
        let connection = self.lock();
        let mut comment = Self::comment_in(&connection, journey, id)?;
        change(&mut comment)?;
        comment.updated_at_ms = now;
        Self::save(&connection, &comment)?;
        Ok(comment)
    }

    pub(crate) fn reply(
        &self,
        journey: JourneyId,
        id: u64,
        author: CommentAuthor,
        author_bot_id: Option<u64>,
        text: &str,
        now: u64,
    ) -> Result<DesignComment, DesignError> {
        let text = body(text)?;
        self.change(journey, id, now, |comment| {
            if comment.replies.len() >= MAX_REPLIES {
                return Err(DesignError::Limit(
                    "a comment keeps at most 200 replies".to_owned(),
                ));
            }
            let next = comment
                .replies
                .iter()
                .map(|reply| reply.id)
                .max()
                .unwrap_or(0)
                + 1;
            comment.replies.push(CommentReply {
                id: next,
                author,
                author_bot_id,
                body: text,
                created_at_ms: now,
            });
            Ok(())
        })
    }

    pub(crate) fn resolve(
        &self,
        journey: JourneyId,
        id: u64,
        resolved: bool,
        now: u64,
    ) -> Result<DesignComment, DesignError> {
        self.change(journey, id, now, |comment| {
            comment.status = if resolved {
                CommentStatus::Resolved
            } else {
                CommentStatus::Open
            };
            Ok(())
        })
    }

    pub(crate) fn mark_delivered(
        &self,
        journey: JourneyId,
        id: u64,
        now: u64,
    ) -> Result<DesignComment, DesignError> {
        self.change(journey, id, now, |comment| {
            comment.delivered_at_ms = Some(now);
            Ok(())
        })
    }

    pub(crate) fn delete_comment(&self, journey: JourneyId, id: u64) -> Result<(), DesignError> {
        let deleted = self
            .lock()
            .execute(
                "DELETE FROM comments WHERE journey = ?1 AND id = ?2",
                params![journey.0, id],
            )
            .map_err(storage)?;
        if deleted == 0 {
            return Err(DesignError::UnknownComment(id));
        }
        Ok(())
    }
}
