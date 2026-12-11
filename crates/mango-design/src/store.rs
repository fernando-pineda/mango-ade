use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};

use crate::assets::{self, MAX_ASSET_BYTES, MAX_PROJECT_ASSET_BYTES};
use crate::document::{Breakpoint, FrameProps, Node, NodeKind, NodeOp, ProjectSettings, Style};
use crate::family::{
    Asset, DesignError, LibraryItem, NewPage, Page, PageId, PageSummary, Project, ProjectDetail,
    ProjectId, ProjectPatch, ProjectSpec, Rect, Version,
};
use crate::ops;

const SCHEMA: &str = "
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    settings TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project INTEGER NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    name TEXT NOT NULL,
    revision INTEGER NOT NULL,
    node_count INTEGER NOT NULL,
    bounds TEXT,
    nodes TEXT NOT NULL,
    updated_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS pages_by_project ON pages (project, position);
CREATE TABLE IF NOT EXISTS library (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project INTEGER NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    nodes TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS library_by_project ON library (project, id);
CREATE TABLE IF NOT EXISTS assets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project INTEGER NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS assets_by_project ON assets (project, id);
CREATE TABLE IF NOT EXISTS versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project INTEGER NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    auto INTEGER NOT NULL,
    page_count INTEGER NOT NULL,
    node_count INTEGER NOT NULL,
    library TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS versions_by_project ON versions (project, id);
CREATE TABLE IF NOT EXISTS version_pages (
    version INTEGER NOT NULL REFERENCES versions (id) ON DELETE CASCADE,
    page INTEGER NOT NULL,
    position INTEGER NOT NULL,
    name TEXT NOT NULL,
    hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS version_pages_by_version ON version_pages (version, position);
CREATE INDEX IF NOT EXISTS version_pages_by_hash ON version_pages (hash);
CREATE TABLE IF NOT EXISTS blobs (
    hash TEXT PRIMARY KEY,
    nodes TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS repos (
    project INTEGER PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    dir TEXT NOT NULL
);
INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', '1');
";

pub const MAX_PROJECTS: usize = 500;
pub const MAX_PAGES: usize = 2000;
pub const MAX_PAGE_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_LIBRARY: usize = 500;
pub const MAX_ASSETS: usize = 1000;
pub const KEEP_AUTO_VERSIONS: usize = 20;
pub const KEEP_NAMED_VERSIONS: usize = 100;
const MAX_PAGES_PER_READ: usize = 64;
const READ_BUDGET_BYTES: usize = 8 * 1024 * 1024;
const MAX_SETTINGS_BYTES: usize = 65_536;
const MAX_DESCRIPTION: usize = 2000;
const PAGE_GAP: f64 = 160.0;
const ROW_WIDTH: f64 = 16_000.0;

const PROJECT_COLUMNS: &str = "id, name, description, settings, created_at_ms, updated_at_ms, (SELECT COUNT(*) FROM pages WHERE pages.project = projects.id)";
const SUMMARY_COLUMNS: &str = "id, name, position, revision, node_count, bounds, updated_at_ms";
const VERSION_COLUMNS: &str = "id, name, auto, page_count, node_count, created_at_ms";
const ASSET_COLUMNS: &str = "id, name, mime, size, created_at_ms";

pub(crate) struct Store {
    connection: Mutex<Connection>,
    assets: PathBuf,
}

pub(crate) fn storage(error: impl std::fmt::Display) -> DesignError {
    DesignError::Storage(error.to_string())
}

fn count(value: usize) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

pub(crate) fn name(value: &str, what: &str) -> Result<String, DesignError> {
    let trimmed = value.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > ops::MAX_NAME
        || trimmed.chars().any(char::is_control)
    {
        return Err(DesignError::Invalid(format!(
            "the {what} name needs visible text, at most 128 characters and no control characters"
        )));
    }
    Ok(trimmed.to_owned())
}

pub(crate) fn parse_nodes(text: &str) -> Result<Vec<Node>, DesignError> {
    if text.len() > MAX_PAGE_BYTES {
        return Err(DesignError::Limit("a page is larger than 4 MiB".to_owned()));
    }
    serde_json::from_str(text).map_err(|error| DesignError::Invalid(format!("nodes: {error}")))
}

pub(crate) fn encode_nodes(nodes: &[Node]) -> Result<String, DesignError> {
    let text = serde_json::to_string(nodes).map_err(storage)?;
    if text.len() > MAX_PAGE_BYTES {
        return Err(DesignError::Limit("a page is larger than 4 MiB".to_owned()));
    }
    Ok(text)
}

fn settings(text: &str) -> Result<String, DesignError> {
    if text.len() > MAX_SETTINGS_BYTES {
        return Err(DesignError::Limit(
            "project settings are larger than 64 KiB".to_owned(),
        ));
    }
    let parsed: ProjectSettings = serde_json::from_str(text)
        .map_err(|error| DesignError::Invalid(format!("settings: {error}")))?;
    crate::ops::validate_tokens(&parsed.tokens)?;
    crate::ops::validate_skills(&parsed)?;
    serde_json::to_string(&parsed).map_err(storage)
}

fn description(value: String) -> Result<String, DesignError> {
    if value.chars().count() > MAX_DESCRIPTION {
        return Err(DesignError::Invalid(
            "the description is longer than 2000 characters".to_owned(),
        ));
    }
    Ok(value)
}

pub(crate) fn hash(text: &str) -> String {
    ring::digest::digest(&ring::digest::SHA256, text.as_bytes())
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

pub(crate) fn starter_frame(id: &str, name: &str, breakpoint: Breakpoint) -> Node {
    let (width, height) = breakpoint.size().unwrap_or((1440.0, 900.0));
    Node {
        id: id.to_owned(),
        parent: None,
        name: name.to_owned(),
        kind: NodeKind::Frame,
        x: 0.0,
        y: 0.0,
        width,
        height,
        visible: true,
        locked: false,
        style: Style {
            fill: Some("#ffffff".to_owned()),
            ..Style::default()
        },
        frame: Some(FrameProps {
            breakpoint,
            clip: true,
        }),
        layout: None,
        text: None,
        code: None,
        component: None,
        asset: None,
        grid_item: None,
        bindings: None,
        shader: None,
        vector: None,
        motion: None,
    }
}

fn project_row(row: &Row<'_>) -> rusqlite::Result<Project> {
    Ok(Project {
        id: ProjectId(row.get(0)?),
        name: row.get(1)?,
        description: row.get(2)?,
        settings: row.get(3)?,
        created_at_ms: row.get(4)?,
        updated_at_ms: row.get(5)?,
        page_count: row.get(6)?,
    })
}

fn summary_row(row: &Row<'_>) -> rusqlite::Result<PageSummary> {
    let bounds: Option<String> = row.get(5)?;
    Ok(PageSummary {
        id: PageId(row.get(0)?),
        name: row.get(1)?,
        position: row.get(2)?,
        revision: row.get(3)?,
        node_count: row.get(4)?,
        bounds: bounds.and_then(|text| decode_rect(&text)),
        updated_at_ms: row.get(6)?,
    })
}

fn encode_rect(rect: Option<Rect>) -> Option<String> {
    rect.map(|rect| format!("{},{},{},{}", rect.x, rect.y, rect.width, rect.height))
}

fn decode_rect(text: &str) -> Option<Rect> {
    let mut parts = text.split(',').map(str::parse::<f64>);
    Some(Rect {
        x: parts.next()?.ok()?,
        y: parts.next()?.ok()?,
        width: parts.next()?.ok()?,
        height: parts.next()?.ok()?,
    })
}

fn version_row(row: &Row<'_>) -> rusqlite::Result<Version> {
    Ok(Version {
        id: row.get(0)?,
        name: row.get(1)?,
        auto: row.get(2)?,
        page_count: row.get(3)?,
        node_count: row.get(4)?,
        created_at_ms: row.get(5)?,
    })
}

fn asset_row(row: &Row<'_>) -> rusqlite::Result<Asset> {
    Ok(Asset {
        id: row.get(0)?,
        name: row.get(1)?,
        mime: row.get(2)?,
        size: row.get(3)?,
        created_at_ms: row.get(4)?,
    })
}

fn library_row(row: &Row<'_>) -> rusqlite::Result<LibraryItem> {
    Ok(LibraryItem {
        id: row.get(0)?,
        name: row.get(1)?,
        category: row.get(2)?,
        nodes: row.get(3)?,
        created_at_ms: row.get(4)?,
    })
}

pub(crate) struct Mutation {
    pub summary: PageSummary,
}

impl Store {
    pub(crate) fn open(dir: &Path) -> Result<Self, DesignError> {
        fs::create_dir_all(dir).map_err(storage)?;
        let connection = Connection::open(dir.join("design.sqlite3")).map_err(storage)?;
        connection.execute_batch(SCHEMA).map_err(storage)?;
        Ok(Self {
            connection: Mutex::new(connection),
            assets: dir.join("assets"),
        })
    }

    fn connection(&self) -> MutexGuard<'_, Connection> {
        self.connection
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn repo(&self, project: ProjectId) -> Result<Option<(String, String)>, DesignError> {
        let connection = self.connection();
        Self::project_in(&connection, project)?;
        connection
            .query_row(
                "SELECT path, dir FROM repos WHERE project = ?1",
                [project.0],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(storage)
    }

    pub(crate) fn link_repo(
        &self,
        project: ProjectId,
        path: &str,
        dir: &str,
    ) -> Result<(), DesignError> {
        let connection = self.connection();
        Self::project_in(&connection, project)?;
        connection
            .execute(
                "INSERT INTO repos (project, path, dir) VALUES (?1, ?2, ?3) ON CONFLICT (project) DO UPDATE SET path = excluded.path, dir = excluded.dir",
                params![project.0, path, dir],
            )
            .map_err(storage)?;
        Ok(())
    }

    pub(crate) fn unlink_repo(&self, project: ProjectId) -> Result<(), DesignError> {
        let connection = self.connection();
        Self::project_in(&connection, project)?;
        connection
            .execute("DELETE FROM repos WHERE project = ?1", [project.0])
            .map_err(storage)?;
        Ok(())
    }

    fn project_in(connection: &Connection, project: ProjectId) -> Result<Project, DesignError> {
        connection
            .query_row(
                &format!("SELECT {PROJECT_COLUMNS} FROM projects WHERE id = ?1"),
                [project.0],
                project_row,
            )
            .optional()
            .map_err(storage)?
            .ok_or(DesignError::UnknownProject(project))
    }

    fn touch(connection: &Connection, project: ProjectId, now: u64) -> Result<(), DesignError> {
        connection
            .execute(
                "UPDATE projects SET updated_at_ms = ?2 WHERE id = ?1",
                params![project.0, now],
            )
            .map_err(storage)?;
        Ok(())
    }

    fn summaries_in(
        connection: &Connection,
        project: ProjectId,
    ) -> Result<Vec<PageSummary>, DesignError> {
        let mut statement = connection
            .prepare(&format!(
                "SELECT {SUMMARY_COLUMNS} FROM pages WHERE project = ?1 ORDER BY position"
            ))
            .map_err(storage)?;
        let rows = statement
            .query_map([project.0], summary_row)
            .map_err(storage)?;
        rows.collect::<rusqlite::Result<_>>().map_err(storage)
    }

    fn summary_in(
        connection: &Connection,
        project: ProjectId,
        page: PageId,
    ) -> Result<PageSummary, DesignError> {
        connection
            .query_row(
                &format!("SELECT {SUMMARY_COLUMNS} FROM pages WHERE id = ?1 AND project = ?2"),
                params![page.0, project.0],
                summary_row,
            )
            .optional()
            .map_err(storage)?
            .ok_or(DesignError::UnknownPage(page))
    }

    fn order_in(connection: &Connection, project: ProjectId) -> Result<Vec<PageId>, DesignError> {
        let mut statement = connection
            .prepare("SELECT id FROM pages WHERE project = ?1 ORDER BY position")
            .map_err(storage)?;
        let rows = statement
            .query_map([project.0], |row| row.get(0).map(PageId))
            .map_err(storage)?;
        rows.collect::<rusqlite::Result<_>>().map_err(storage)
    }

    fn renumber(transaction: &Transaction<'_>, order: &[PageId]) -> Result<(), DesignError> {
        let mut statement = transaction
            .prepare("UPDATE pages SET position = ?2 WHERE id = ?1")
            .map_err(storage)?;
        for (position, page) in order.iter().enumerate() {
            statement
                .execute(params![page.0, count(position)])
                .map_err(storage)?;
        }
        Ok(())
    }

    pub(crate) fn projects(&self) -> Result<Vec<Project>, DesignError> {
        let connection = self.connection();
        let mut statement = connection
            .prepare(&format!(
                "SELECT {PROJECT_COLUMNS} FROM projects ORDER BY updated_at_ms DESC, id DESC"
            ))
            .map_err(storage)?;
        let rows = statement.query_map([], project_row).map_err(storage)?;
        rows.collect::<rusqlite::Result<_>>().map_err(storage)
    }

    pub(crate) fn project(&self, project: ProjectId) -> Result<Project, DesignError> {
        Self::project_in(&self.connection(), project)
    }

    pub(crate) fn detail(&self, project: ProjectId) -> Result<ProjectDetail, DesignError> {
        let connection = self.connection();
        Ok(ProjectDetail {
            project: Self::project_in(&connection, project)?,
            pages: Self::summaries_in(&connection, project)?,
        })
    }

    pub(crate) fn create_project(
        &self,
        spec: ProjectSpec,
        now: u64,
    ) -> Result<Project, DesignError> {
        let name = name(&spec.name, "project")?;
        let description = description(spec.description)?;
        let connection = self.connection();
        let existing: i64 = connection
            .query_row("SELECT COUNT(*) FROM projects", [], |row| row.get(0))
            .map_err(storage)?;
        if usize::try_from(existing).unwrap_or(usize::MAX) >= MAX_PROJECTS {
            return Err(DesignError::Limit(format!(
                "there are at most {MAX_PROJECTS} design projects"
            )));
        }
        let settings = serde_json::to_string(&ProjectSettings::default()).map_err(storage)?;
        connection
            .execute(
                "INSERT INTO projects (name, description, settings, created_at_ms, updated_at_ms) VALUES (?1, ?2, ?3, ?4, ?4)",
                params![name, description, settings, now],
            )
            .map_err(storage)?;
        Self::project_in(
            &connection,
            ProjectId(connection.last_insert_rowid().cast_unsigned()),
        )
    }

    pub(crate) fn update_project(
        &self,
        project: ProjectId,
        patch: ProjectPatch,
        now: u64,
    ) -> Result<Project, DesignError> {
        let connection = self.connection();
        let current = Self::project_in(&connection, project)?;
        let name = patch
            .name
            .map_or(Ok(current.name), |value| name(&value, "project"))?;
        let description = patch
            .description
            .map_or(Ok(current.description), description)?;
        let settings = patch
            .settings
            .map_or(Ok(current.settings), |value| settings(&value))?;
        connection
            .execute(
                "UPDATE projects SET name = ?2, description = ?3, settings = ?4, updated_at_ms = ?5 WHERE id = ?1",
                params![project.0, name, description, settings, now],
            )
            .map_err(storage)?;
        Self::project_in(&connection, project)
    }

    pub(crate) fn delete_project(&self, project: ProjectId) -> Result<(), DesignError> {
        let connection = self.connection();
        if connection
            .execute("DELETE FROM projects WHERE id = ?1", [project.0])
            .map_err(storage)?
            == 0
        {
            return Err(DesignError::UnknownProject(project));
        }
        Self::collect_blobs(&connection)?;
        let dir = self.assets.join(project.0.to_string());
        if dir.exists() {
            fs::remove_dir_all(dir).map_err(storage)?;
        }
        Ok(())
    }

    pub(crate) fn pages(
        &self,
        project: ProjectId,
        pages: &[PageId],
    ) -> Result<Vec<Page>, DesignError> {
        if pages.len() > MAX_PAGES_PER_READ {
            return Err(DesignError::Limit(format!(
                "read at most {MAX_PAGES_PER_READ} pages at once"
            )));
        }
        let connection = self.connection();
        Self::project_in(&connection, project)?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT {SUMMARY_COLUMNS}, nodes FROM pages WHERE id = ?1 AND project = ?2"
            ))
            .map_err(storage)?;
        let mut found = Vec::with_capacity(pages.len());
        let mut budget = 0;
        for page in pages {
            let Some(loaded) = statement
                .query_row(params![page.0, project.0], |row| {
                    Ok(Page {
                        summary: summary_row(row)?,
                        nodes: row.get(7)?,
                    })
                })
                .optional()
                .map_err(storage)?
            else {
                return Err(DesignError::UnknownPage(*page));
            };
            budget += loaded.nodes.len();
            if budget > READ_BUDGET_BYTES && !found.is_empty() {
                break;
            }
            found.push(loaded);
        }
        Ok(found)
    }

    pub(crate) fn create_pages(
        &self,
        project: ProjectId,
        pages: Vec<NewPage>,
        now: u64,
    ) -> Result<Vec<PageSummary>, DesignError> {
        let mut connection = self.connection();
        Self::project_in(&connection, project)?;
        let mut summaries = Self::summaries_in(&connection, project)?;
        if summaries.len() + pages.len() > MAX_PAGES {
            return Err(DesignError::Limit(format!(
                "a project holds at most {MAX_PAGES} pages"
            )));
        }
        let transaction = connection.transaction().map_err(storage)?;
        let mut order: Vec<PageId> = summaries.iter().map(|summary| summary.id).collect();
        let mut created = Vec::with_capacity(pages.len());
        for page in pages {
            let page_name = name(&page.name, "page")?;
            let mut nodes = parse_nodes(&page.nodes)?;
            ops::validate(&nodes)?;
            if !page.placed {
                place(&mut nodes, &summaries);
            }
            let text = encode_nodes(&nodes)?;
            let bounds = ops::bounds(&nodes);
            transaction
                .execute(
                    "INSERT INTO pages (project, position, name, revision, node_count, bounds, nodes, updated_at_ms) VALUES (?1, ?2, ?3, 1, ?4, ?5, ?6, ?7)",
                    params![project.0, count(order.len()), page_name, count(nodes.len()), encode_rect(bounds), text, now],
                )
                .map_err(storage)?;
            let id = PageId(transaction.last_insert_rowid().cast_unsigned());
            let at = page
                .index
                .and_then(|index| usize::try_from(index).ok())
                .map_or(order.len(), |index| index.min(order.len()));
            order.insert(at, id);
            let summary = PageSummary {
                id,
                name: page_name,
                position: 0,
                revision: 1,
                node_count: count(nodes.len()),
                bounds,
                updated_at_ms: now,
            };
            summaries.push(summary.clone());
            created.push(summary);
        }
        Self::renumber(&transaction, &order)?;
        Self::touch(&transaction, project, now)?;
        transaction.commit().map_err(storage)?;
        for summary in &mut created {
            summary.position = count(
                order
                    .iter()
                    .position(|id| *id == summary.id)
                    .unwrap_or_default(),
            );
        }
        Ok(created)
    }

    pub(crate) fn rename_page(
        &self,
        project: ProjectId,
        page: PageId,
        new_name: &str,
        now: u64,
    ) -> Result<PageSummary, DesignError> {
        let new_name = name(new_name, "page")?;
        let connection = self.connection();
        if connection
            .execute(
                "UPDATE pages SET name = ?3, updated_at_ms = ?4 WHERE id = ?1 AND project = ?2",
                params![page.0, project.0, new_name, now],
            )
            .map_err(storage)?
            == 0
        {
            return Err(DesignError::UnknownPage(page));
        }
        Self::touch(&connection, project, now)?;
        Self::summary_in(&connection, project, page)
    }

    pub(crate) fn move_page(
        &self,
        project: ProjectId,
        page: PageId,
        index: u32,
        now: u64,
    ) -> Result<Vec<PageId>, DesignError> {
        let mut connection = self.connection();
        let mut order = Self::order_in(&connection, project)?;
        let from = order
            .iter()
            .position(|id| *id == page)
            .ok_or(DesignError::UnknownPage(page))?;
        order.remove(from);
        let to = usize::try_from(index)
            .unwrap_or(usize::MAX)
            .min(order.len());
        order.insert(to, page);
        let transaction = connection.transaction().map_err(storage)?;
        Self::renumber(&transaction, &order)?;
        Self::touch(&transaction, project, now)?;
        transaction.commit().map_err(storage)?;
        Ok(order)
    }

    pub(crate) fn delete_page(
        &self,
        project: ProjectId,
        page: PageId,
        now: u64,
    ) -> Result<(), DesignError> {
        let mut connection = self.connection();
        let transaction = connection.transaction().map_err(storage)?;
        if transaction
            .execute(
                "DELETE FROM pages WHERE id = ?1 AND project = ?2",
                params![page.0, project.0],
            )
            .map_err(storage)?
            == 0
        {
            return Err(DesignError::UnknownPage(page));
        }
        let order = Self::order_in(&transaction, project)?;
        Self::renumber(&transaction, &order)?;
        Self::touch(&transaction, project, now)?;
        transaction.commit().map_err(storage)
    }

    pub(crate) fn mutate(
        &self,
        project: ProjectId,
        page: PageId,
        expected: Option<u64>,
        ops_list: Vec<NodeOp>,
        now: u64,
    ) -> Result<Mutation, DesignError> {
        let mut connection = self.connection();
        let transaction = connection.transaction().map_err(storage)?;
        let (revision, text): (u64, String) = transaction
            .query_row(
                "SELECT revision, nodes FROM pages WHERE id = ?1 AND project = ?2",
                params![page.0, project.0],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(storage)?
            .ok_or(DesignError::UnknownPage(page))?;
        if expected.is_some_and(|expected| expected != revision) {
            return Err(DesignError::Conflict(revision));
        }
        let mut nodes = parse_nodes(&text)?;
        ops::apply(&mut nodes, ops_list)?;
        let text = encode_nodes(&nodes)?;
        transaction
            .execute(
                "UPDATE pages SET revision = ?3, node_count = ?4, bounds = ?5, nodes = ?6, updated_at_ms = ?7 WHERE id = ?1 AND project = ?2",
                params![page.0, project.0, revision + 1, count(nodes.len()), encode_rect(ops::bounds(&nodes)), text, now],
            )
            .map_err(storage)?;
        Self::touch(&transaction, project, now)?;
        let summary = Self::summary_in(&transaction, project, page)?;
        transaction.commit().map_err(storage)?;
        Ok(Mutation { summary })
    }

    pub(crate) fn library(&self, project: ProjectId) -> Result<Vec<LibraryItem>, DesignError> {
        let connection = self.connection();
        Self::project_in(&connection, project)?;
        Self::library_in(&connection, project)
    }

    fn library_in(
        connection: &Connection,
        project: ProjectId,
    ) -> Result<Vec<LibraryItem>, DesignError> {
        let mut statement = connection
            .prepare(
                "SELECT id, name, category, nodes, created_at_ms FROM library WHERE project = ?1 ORDER BY id",
            )
            .map_err(storage)?;
        let rows = statement
            .query_map([project.0], library_row)
            .map_err(storage)?;
        rows.collect::<rusqlite::Result<_>>().map_err(storage)
    }

    pub(crate) fn save_library_item(
        &self,
        project: ProjectId,
        item_name: &str,
        category: &str,
        nodes: &str,
        now: u64,
    ) -> Result<LibraryItem, DesignError> {
        let item_name = name(item_name, "component")?;
        let category = if category.trim().is_empty() {
            "Components".to_owned()
        } else {
            name(category, "category")?
        };
        let parsed = parse_nodes(nodes)?;
        if parsed.is_empty() {
            return Err(DesignError::Invalid(
                "a component needs at least one node".to_owned(),
            ));
        }
        ops::validate(&parsed)?;
        let text = encode_nodes(&parsed)?;
        let connection = self.connection();
        Self::project_in(&connection, project)?;
        let existing: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM library WHERE project = ?1",
                [project.0],
                |row| row.get(0),
            )
            .map_err(storage)?;
        if usize::try_from(existing).unwrap_or(usize::MAX) >= MAX_LIBRARY {
            return Err(DesignError::Limit(format!(
                "a project library holds at most {MAX_LIBRARY} components"
            )));
        }
        connection
            .execute(
                "INSERT INTO library (project, name, category, nodes, created_at_ms) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![project.0, item_name, category, text, now],
            )
            .map_err(storage)?;
        Ok(LibraryItem {
            id: connection.last_insert_rowid().cast_unsigned(),
            name: item_name,
            category,
            nodes: text,
            created_at_ms: now,
        })
    }

    pub(crate) fn delete_library_item(
        &self,
        project: ProjectId,
        item: u64,
    ) -> Result<(), DesignError> {
        let connection = self.connection();
        if connection
            .execute(
                "DELETE FROM library WHERE id = ?1 AND project = ?2",
                params![item, project.0],
            )
            .map_err(storage)?
            == 0
        {
            return Err(DesignError::UnknownLibraryItem(item));
        }
        Ok(())
    }

    pub(crate) fn assets(&self, project: ProjectId) -> Result<Vec<Asset>, DesignError> {
        let connection = self.connection();
        Self::project_in(&connection, project)?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT {ASSET_COLUMNS} FROM assets WHERE project = ?1 ORDER BY id DESC"
            ))
            .map_err(storage)?;
        let rows = statement
            .query_map([project.0], asset_row)
            .map_err(storage)?;
        rows.collect::<rusqlite::Result<_>>().map_err(storage)
    }

    fn asset_path(&self, project: ProjectId, asset: u64) -> PathBuf {
        self.assets
            .join(project.0.to_string())
            .join(asset.to_string())
    }

    pub(crate) fn add_asset(
        &self,
        project: ProjectId,
        asset_name: &str,
        bytes: &[u8],
        now: u64,
    ) -> Result<Asset, DesignError> {
        let asset_name = name(asset_name, "asset")?;
        if bytes.len() > MAX_ASSET_BYTES {
            return Err(DesignError::Limit("an asset is at most 12 MiB".to_owned()));
        }
        let mime = assets::sniff(bytes).ok_or_else(|| {
            DesignError::Invalid("assets are PNG, JPEG, GIF, WebP or SVG images".to_owned())
        })?;
        let mut connection = self.connection();
        Self::project_in(&connection, project)?;
        let (existing, used): (i64, i64) = connection
            .query_row(
                "SELECT COUNT(*), COALESCE(SUM(size), 0) FROM assets WHERE project = ?1",
                [project.0],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(storage)?;
        if usize::try_from(existing).unwrap_or(usize::MAX) >= MAX_ASSETS
            || usize::try_from(used).unwrap_or(usize::MAX) + bytes.len() > MAX_PROJECT_ASSET_BYTES
        {
            return Err(DesignError::Limit(
                "a project holds at most 1000 assets and 256 MiB of them".to_owned(),
            ));
        }
        let transaction = connection.transaction().map_err(storage)?;
        transaction
            .execute(
                "INSERT INTO assets (project, name, mime, size, created_at_ms) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![project.0, asset_name, mime, bytes.len(), now],
            )
            .map_err(storage)?;
        let id = transaction.last_insert_rowid().cast_unsigned();
        let path = self.asset_path(project, id);
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir).map_err(storage)?;
        }
        fs::write(&path, bytes).map_err(storage)?;
        transaction.commit().map_err(storage)?;
        Ok(Asset {
            id,
            name: asset_name,
            mime: mime.to_owned(),
            size: bytes.len() as u64,
            created_at_ms: now,
        })
    }

    pub(crate) fn asset(
        &self,
        project: ProjectId,
        asset: u64,
    ) -> Result<(Asset, Vec<u8>), DesignError> {
        let found = self
            .connection()
            .query_row(
                &format!("SELECT {ASSET_COLUMNS} FROM assets WHERE id = ?1 AND project = ?2"),
                params![asset, project.0],
                asset_row,
            )
            .optional()
            .map_err(storage)?
            .ok_or(DesignError::UnknownAsset(asset))?;
        let bytes = fs::read(self.asset_path(project, asset)).map_err(storage)?;
        Ok((found, bytes))
    }

    pub(crate) fn delete_asset(&self, project: ProjectId, asset: u64) -> Result<(), DesignError> {
        let connection = self.connection();
        let used: i64 = connection
            .query_row(
                "SELECT (SELECT COUNT(*) FROM pages WHERE project = ?1 AND (instr(nodes, ?2) > 0 OR instr(nodes, ?3) > 0))
                    + (SELECT COUNT(*) FROM library WHERE project = ?1 AND (instr(nodes, ?2) > 0 OR instr(nodes, ?3) > 0))
                    + (SELECT COUNT(*) FROM versions WHERE project = ?1 AND (instr(library, ?2) > 0 OR instr(library, ?3) > 0))
                    + (SELECT COUNT(*) FROM blobs WHERE hash IN (SELECT hash FROM version_pages JOIN versions ON versions.id = version_pages.version WHERE versions.project = ?1) AND (instr(nodes, ?2) > 0 OR instr(nodes, ?3) > 0))",
                params![
                    project.0,
                    format!("\"asset\":{asset}}}"),
                    format!("\"asset\":{asset},")
                ],
                |row| row.get(0),
            )
            .map_err(storage)?;
        if used > 0 {
            return Err(DesignError::Invalid(format!(
                "asset {asset} is still used by a page, component or saved version; remove those images first"
            )));
        }
        if connection
            .execute(
                "DELETE FROM assets WHERE id = ?1 AND project = ?2",
                params![asset, project.0],
            )
            .map_err(storage)?
            == 0
        {
            return Err(DesignError::UnknownAsset(asset));
        }
        let path = self.asset_path(project, asset);
        if path.exists() {
            fs::remove_file(path).map_err(storage)?;
        }
        Ok(())
    }

    pub(crate) fn versions(&self, project: ProjectId) -> Result<Vec<Version>, DesignError> {
        let connection = self.connection();
        Self::project_in(&connection, project)?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT {VERSION_COLUMNS} FROM versions WHERE project = ?1 ORDER BY id DESC"
            ))
            .map_err(storage)?;
        let rows = statement
            .query_map([project.0], version_row)
            .map_err(storage)?;
        rows.collect::<rusqlite::Result<_>>().map_err(storage)
    }

    pub(crate) fn latest_version_ms(&self, project: ProjectId) -> Result<Option<u64>, DesignError> {
        self.connection()
            .query_row(
                "SELECT MAX(created_at_ms) FROM versions WHERE project = ?1",
                [project.0],
                |row| row.get(0),
            )
            .map_err(storage)
    }

    pub(crate) fn create_version(
        &self,
        project: ProjectId,
        version_name: &str,
        auto: bool,
        now: u64,
    ) -> Result<Version, DesignError> {
        let version_name = name(version_name, "version")?;
        let mut connection = self.connection();
        Self::project_in(&connection, project)?;
        let transaction = connection.transaction().map_err(storage)?;
        let version = Self::snapshot(&transaction, project, &version_name, auto, now)?;
        transaction.commit().map_err(storage)?;
        Ok(version)
    }

    fn snapshot(
        transaction: &Transaction<'_>,
        project: ProjectId,
        version_name: &str,
        auto: bool,
        now: u64,
    ) -> Result<Version, DesignError> {
        let library =
            serde_json::to_string(&Self::library_in(transaction, project)?).map_err(storage)?;
        let pages: Vec<(u64, u32, String, u32, String)> = {
            let mut statement = transaction
                .prepare(
                    "SELECT id, position, name, node_count, nodes FROM pages WHERE project = ?1 ORDER BY position",
                )
                .map_err(storage)?;
            let rows = statement
                .query_map([project.0], |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                })
                .map_err(storage)?;
            rows.collect::<rusqlite::Result<_>>().map_err(storage)?
        };
        let node_count = pages.iter().map(|page| page.3).sum::<u32>();
        transaction
            .execute(
                "INSERT INTO versions (project, name, auto, page_count, node_count, library, created_at_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![project.0, version_name, auto, count(pages.len()), node_count, library, now],
            )
            .map_err(storage)?;
        let version = transaction.last_insert_rowid().cast_unsigned();
        {
            let mut blob = transaction
                .prepare("INSERT OR IGNORE INTO blobs (hash, nodes) VALUES (?1, ?2)")
                .map_err(storage)?;
            let mut entry = transaction
                .prepare(
                    "INSERT INTO version_pages (version, page, position, name, hash) VALUES (?1, ?2, ?3, ?4, ?5)",
                )
                .map_err(storage)?;
            for (id, position, page_name, _, nodes) in &pages {
                let digest = hash(nodes);
                blob.execute(params![digest, nodes]).map_err(storage)?;
                entry
                    .execute(params![version, id, position, page_name, digest])
                    .map_err(storage)?;
            }
        }
        Self::prune(transaction, project, auto)?;
        Ok(Version {
            id: version,
            name: version_name.to_owned(),
            auto,
            page_count: count(pages.len()),
            node_count,
            created_at_ms: now,
        })
    }

    fn prune(
        transaction: &Transaction<'_>,
        project: ProjectId,
        auto: bool,
    ) -> Result<(), DesignError> {
        let keep = if auto {
            KEEP_AUTO_VERSIONS
        } else {
            KEEP_NAMED_VERSIONS
        };
        let removed = transaction
            .execute(
                "DELETE FROM versions WHERE project = ?1 AND auto = ?2 AND id NOT IN (SELECT id FROM versions WHERE project = ?1 AND auto = ?2 ORDER BY id DESC LIMIT ?3)",
                params![project.0, auto, keep],
            )
            .map_err(storage)?;
        if removed > 0 {
            Self::collect_blobs(transaction)?;
        }
        Ok(())
    }

    fn collect_blobs(connection: &Connection) -> Result<(), DesignError> {
        connection
            .execute(
                "DELETE FROM blobs WHERE hash NOT IN (SELECT hash FROM version_pages)",
                [],
            )
            .map_err(storage)?;
        Ok(())
    }

    pub(crate) fn restore_version(
        &self,
        project: ProjectId,
        version: u64,
        now: u64,
    ) -> Result<Version, DesignError> {
        let mut connection = self.connection();
        Self::project_in(&connection, project)?;
        let (version_name, library): (String, String) = connection
            .query_row(
                "SELECT name, library FROM versions WHERE id = ?1 AND project = ?2",
                params![version, project.0],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(storage)?
            .ok_or(DesignError::UnknownVersion(version))?;
        let library: Vec<LibraryItem> = serde_json::from_str(&library).map_err(storage)?;
        let transaction = connection.transaction().map_err(storage)?;
        let safety = Self::snapshot(
            &transaction,
            project,
            &format!("Before restoring {version_name}"),
            true,
            now,
        )?;
        let revision: u64 = transaction
            .query_row(
                "SELECT COALESCE(MAX(revision), 0) FROM pages WHERE project = ?1",
                [project.0],
                |row| row.get(0),
            )
            .map_err(storage)?;
        let pages: Vec<(u64, u32, String, String)> = {
            let mut statement = transaction
                .prepare(
                    "SELECT version_pages.page, version_pages.position, version_pages.name, blobs.nodes FROM version_pages JOIN blobs ON blobs.hash = version_pages.hash WHERE version_pages.version = ?1 ORDER BY version_pages.position",
                )
                .map_err(storage)?;
            let rows = statement
                .query_map([version], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
                })
                .map_err(storage)?;
            rows.collect::<rusqlite::Result<_>>().map_err(storage)?
        };
        transaction
            .execute("DELETE FROM pages WHERE project = ?1", [project.0])
            .map_err(storage)?;
        transaction
            .execute("DELETE FROM library WHERE project = ?1", [project.0])
            .map_err(storage)?;
        for (position, (id, _, page_name, nodes)) in pages.iter().enumerate() {
            let parsed = parse_nodes(nodes)?;
            transaction
                .execute(
                    "INSERT INTO pages (id, project, position, name, revision, node_count, bounds, nodes, updated_at_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                    params![id, project.0, count(position), page_name, revision + 1, count(parsed.len()), encode_rect(ops::bounds(&parsed)), encode_nodes(&parsed)?, now],
                )
                .map_err(storage)?;
        }
        for item in library {
            transaction
                .execute(
                    "INSERT INTO library (id, project, name, category, nodes, created_at_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![item.id, project.0, item.name, item.category, item.nodes, item.created_at_ms],
                )
                .map_err(storage)?;
        }
        Self::touch(&transaction, project, now)?;
        transaction.commit().map_err(storage)?;
        Ok(safety)
    }
}

fn place(nodes: &mut [Node], existing: &[PageSummary]) {
    let Some(bounds) = ops::bounds(nodes) else {
        return;
    };
    let placed: Vec<Rect> = existing
        .iter()
        .filter_map(|summary| summary.bounds)
        .collect();
    let (x, y) = match placed.last() {
        None => (0.0, 0.0),
        Some(last) => {
            let next = last.x + last.width + PAGE_GAP;
            if next + bounds.width <= ROW_WIDTH {
                (next, last.y)
            } else {
                let bottom = placed
                    .iter()
                    .map(|rect| rect.y + rect.height)
                    .fold(f64::MIN, f64::max);
                let left = placed.iter().map(|rect| rect.x).fold(f64::MAX, f64::min);
                (left.min(0.0), bottom + PAGE_GAP)
            }
        }
    };
    for node in nodes.iter_mut().filter(|node| node.parent.is_none()) {
        node.x += x - bounds.x;
        node.y += y - bounds.y;
    }
}
