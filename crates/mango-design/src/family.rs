use mango_protocol::{Family, FamilyId, bytes_or_base64};
use serde::{Deserialize, Serialize};

pub enum Design {}

impl Family for Design {
    const ID: FamilyId = FamilyId::DESIGN;
    const VERSION: u16 = 1;
    type Request = DesignRequest;
    type Response = DesignResponse;
    type Event = DesignEvent;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct ProjectId(pub u64);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct PageId(pub u64);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: ProjectId,
    pub name: String,
    pub description: String,
    pub settings: String,
    pub page_count: u32,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectSpec {
    pub name: String,
    pub description: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectPatch {
    pub name: Option<String>,
    pub description: Option<String>,
    pub settings: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageSummary {
    pub id: PageId,
    pub name: String,
    pub position: u32,
    pub revision: u64,
    pub node_count: u32,
    pub bounds: Option<Rect>,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Page {
    pub summary: PageSummary,
    pub nodes: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NewPage {
    pub name: String,
    pub index: Option<u32>,
    pub nodes: String,
    pub placed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProjectDetail {
    pub project: Project,
    pub pages: Vec<PageSummary>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryItem {
    pub id: u64,
    pub name: String,
    pub category: String,
    pub nodes: String,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    pub id: u64,
    pub name: String,
    pub mime: String,
    pub size: u64,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssetData {
    pub asset: Asset,
    #[serde(with = "bytes_or_base64")]
    pub bytes: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    pub id: u64,
    pub name: String,
    pub auto: bool,
    pub page_count: u32,
    pub node_count: u32,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DesignRequest {
    ListProjects,
    GetProject(ProjectId),
    CreateProject(ProjectSpec),
    UpdateProject {
        project: ProjectId,
        patch: ProjectPatch,
    },
    DeleteProject(ProjectId),
    GetPages {
        project: ProjectId,
        pages: Vec<PageId>,
    },
    CreatePages {
        project: ProjectId,
        pages: Vec<NewPage>,
    },
    RenamePage {
        project: ProjectId,
        page: PageId,
        name: String,
    },
    MovePage {
        project: ProjectId,
        page: PageId,
        index: u32,
    },
    DeletePage {
        project: ProjectId,
        page: PageId,
    },
    MutateNodes {
        project: ProjectId,
        page: PageId,
        origin: String,
        expected_revision: Option<u64>,
        ops: String,
    },
    ListLibrary(ProjectId),
    SaveLibraryItem {
        project: ProjectId,
        name: String,
        category: String,
        nodes: String,
    },
    DeleteLibraryItem {
        project: ProjectId,
        item: u64,
    },
    ListAssets(ProjectId),
    AddAsset {
        project: ProjectId,
        name: String,
        #[serde(with = "bytes_or_base64")]
        bytes: Vec<u8>,
    },
    GetAsset {
        project: ProjectId,
        asset: u64,
    },
    DeleteAsset {
        project: ProjectId,
        asset: u64,
    },
    ListVersions(ProjectId),
    CreateVersion {
        project: ProjectId,
        name: String,
    },
    RestoreVersion {
        project: ProjectId,
        version: u64,
    },
    Watch(Option<ProjectId>),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DesignResponse {
    Projects(Vec<Project>),
    Project(Project),
    Detail(ProjectDetail),
    Pages(Vec<Page>),
    Summaries(Vec<PageSummary>),
    Summary(PageSummary),
    Library(Vec<LibraryItem>),
    LibraryItem(LibraryItem),
    Assets(Vec<Asset>),
    Asset(Asset),
    AssetData(AssetData),
    Versions(Vec<Version>),
    Version(Version),
    Done,
    Error(DesignError),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DesignEvent {
    ProjectChanged(Project),
    ProjectDeleted(ProjectId),
    PageChanged {
        project: ProjectId,
        page: PageSummary,
    },
    PageDeleted {
        project: ProjectId,
        page: PageId,
    },
    PagesReordered {
        project: ProjectId,
        order: Vec<PageId>,
    },
    NodesChanged {
        project: ProjectId,
        page: PageSummary,
        origin: String,
        ops: Option<String>,
    },
    LibraryChanged(ProjectId),
    AssetsChanged(ProjectId),
    VersionsChanged(ProjectId),
    Restored(ProjectId),
    Resync,
}

impl DesignEvent {
    pub fn project(&self) -> Option<ProjectId> {
        match self {
            Self::ProjectChanged(project) => Some(project.id),
            Self::ProjectDeleted(project)
            | Self::PageChanged { project, .. }
            | Self::PageDeleted { project, .. }
            | Self::PagesReordered { project, .. }
            | Self::NodesChanged { project, .. }
            | Self::LibraryChanged(project)
            | Self::AssetsChanged(project)
            | Self::VersionsChanged(project)
            | Self::Restored(project) => Some(*project),
            Self::Resync => None,
        }
    }

    pub fn concerns(&self, watched: Option<ProjectId>) -> bool {
        matches!(
            self,
            Self::ProjectChanged(_) | Self::ProjectDeleted(_) | Self::Resync
        ) || watched.is_some_and(|watched| self.project() == Some(watched))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
#[serde(rename_all = "snake_case")]
pub enum DesignError {
    #[error("no design project {}", .0.0)]
    UnknownProject(ProjectId),
    #[error("no page {} in this project", .0.0)]
    UnknownPage(PageId),
    #[error("no node {0:?} on this page")]
    UnknownNode(String),
    #[error("no library item {0} in this project")]
    UnknownLibraryItem(u64),
    #[error("no asset {0} in this project")]
    UnknownAsset(u64),
    #[error("no version {0} in this project")]
    UnknownVersion(u64),
    #[error("the page changed meanwhile; it is now at revision {0}")]
    Conflict(u64),
    #[error("{0}")]
    Invalid(String),
    #[error("{0}")]
    Limit(String),
    #[error("design storage failed: {0}")]
    Storage(String),
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tag(request: &DesignRequest) -> u8 {
        postcard::to_allocvec(request).unwrap()[0]
    }

    #[test]
    fn the_design_family_is_twelve() {
        assert_eq!(FamilyId::DESIGN, FamilyId(12));
        assert_eq!(Design::ID, FamilyId::DESIGN);
    }

    #[test]
    fn request_tags_are_stable() {
        let project = ProjectId(1);
        let page = PageId(2);
        let requests = [
            DesignRequest::ListProjects,
            DesignRequest::GetProject(project),
            DesignRequest::CreateProject(ProjectSpec {
                name: "a".to_owned(),
                description: String::new(),
            }),
            DesignRequest::UpdateProject {
                project,
                patch: ProjectPatch::default(),
            },
            DesignRequest::DeleteProject(project),
            DesignRequest::GetPages {
                project,
                pages: vec![page],
            },
            DesignRequest::CreatePages {
                project,
                pages: Vec::new(),
            },
            DesignRequest::RenamePage {
                project,
                page,
                name: "b".to_owned(),
            },
            DesignRequest::MovePage {
                project,
                page,
                index: 0,
            },
            DesignRequest::DeletePage { project, page },
            DesignRequest::MutateNodes {
                project,
                page,
                origin: String::new(),
                expected_revision: None,
                ops: "[]".to_owned(),
            },
            DesignRequest::ListLibrary(project),
            DesignRequest::SaveLibraryItem {
                project,
                name: String::new(),
                category: String::new(),
                nodes: "[]".to_owned(),
            },
            DesignRequest::DeleteLibraryItem { project, item: 1 },
            DesignRequest::ListAssets(project),
            DesignRequest::AddAsset {
                project,
                name: String::new(),
                bytes: Vec::new(),
            },
            DesignRequest::GetAsset { project, asset: 1 },
            DesignRequest::DeleteAsset { project, asset: 1 },
            DesignRequest::ListVersions(project),
            DesignRequest::CreateVersion {
                project,
                name: String::new(),
            },
            DesignRequest::RestoreVersion {
                project,
                version: 1,
            },
            DesignRequest::Watch(None),
        ];
        for (expected, request) in requests.iter().enumerate() {
            assert_eq!(usize::from(tag(request)), expected, "{request:?}");
            let encoded = postcard::to_allocvec(request).unwrap();
            assert_eq!(
                &postcard::from_bytes::<DesignRequest>(&encoded).unwrap(),
                request
            );
            let json = serde_json::to_string(request).unwrap();
            assert_eq!(
                &serde_json::from_str::<DesignRequest>(&json).unwrap(),
                request
            );
        }
    }

    #[test]
    fn asset_bytes_are_base64_in_json_and_raw_on_the_wire() {
        let request = DesignRequest::AddAsset {
            project: ProjectId(1),
            name: "a.png".to_owned(),
            bytes: vec![1, 2, 3],
        };
        let json = serde_json::to_value(&request).unwrap();
        assert_eq!(json["add_asset"]["bytes"], "AQID");
        let wire = postcard::to_allocvec(&request).unwrap();
        assert!(wire.ends_with(&[3, 1, 2, 3]));
    }

    #[test]
    fn watchers_receive_project_list_events_and_their_project_only() {
        let event = DesignEvent::LibraryChanged(ProjectId(3));
        assert!(event.concerns(Some(ProjectId(3))));
        assert!(!event.concerns(Some(ProjectId(4))));
        assert!(!event.concerns(None));
        assert!(DesignEvent::ProjectDeleted(ProjectId(4)).concerns(None));
    }
}
