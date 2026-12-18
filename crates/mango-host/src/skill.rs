use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

use crate::HostError;
use crate::family::{SkillCopy, SkillState};

const BUNDLED: &str = include_str!("../../../skill/mango/SKILL.md");
const FILE: &str = "SKILL.md";
const STAGED: &str = "SKILL.md.new";

pub(crate) fn status(home: &Path, folder: &str) -> Result<SkillCopy, HostError> {
    let path = resolve(home, folder)?.join(FILE);
    let state = match fs::metadata(&path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => SkillState::Missing,
        Err(error) => return Err(error.into()),
        Ok(metadata) if !metadata.is_file() || metadata.len() != BUNDLED.len() as u64 => {
            SkillState::Different
        }
        Ok(_) if fs::read(&path)? == BUNDLED.as_bytes() => SkillState::Current,
        Ok(_) => SkillState::Different,
    };
    Ok(SkillCopy {
        folder: folder.to_owned(),
        path: path.display().to_string(),
        state,
    })
}

pub(crate) fn install(home: &Path, folder: &str) -> Result<SkillCopy, HostError> {
    write(&resolve(home, folder)?, BUNDLED.as_bytes())?;
    status(home, folder)
}

pub(crate) fn write(dir: &Path, contents: &[u8]) -> Result<(), HostError> {
    let target = dir.join(FILE);
    match fs::symlink_metadata(&target) {
        Ok(metadata) if !metadata.is_file() => return Err(HostError::NotAFile(target)),
        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error.into()),
        _ => {}
    }
    fs::create_dir_all(dir)?;
    let staged = dir.join(STAGED);
    if let Err(error) = fs::remove_file(&staged)
        && error.kind() != io::ErrorKind::NotFound
    {
        return Err(error.into());
    }
    let written = write_staged(&staged, contents).and_then(|()| fs::rename(&staged, &target));
    if written.is_err() {
        let _ = fs::remove_file(&staged);
    }
    Ok(written?)
}

fn write_staged(staged: &Path, contents: &[u8]) -> io::Result<()> {
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o644)
        .open(staged)?;
    file.write_all(contents)?;
    file.sync_all()
}

pub fn is_skill_folder(folder: &str) -> bool {
    !folder.contains('\0')
        && !folder.split('/').any(|segment| segment == "..")
        && (folder.starts_with("~/") || folder.starts_with('/'))
}

fn resolve(home: &Path, folder: &str) -> Result<PathBuf, HostError> {
    if !is_skill_folder(folder) {
        return Err(HostError::Folder(folder.to_owned()));
    }
    Ok(folder
        .strip_prefix("~/")
        .map_or_else(|| PathBuf::from(folder), |rest| home.join(rest)))
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    use super::{BUNDLED, install, status};
    use crate::HostError;
    use crate::family::SkillState;

    struct Home(PathBuf);

    impl Home {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let path = std::env::temp_dir().join(format!(
                "mango-host-skill-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::SeqCst)
            ));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for Home {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.0).unwrap();
        }
    }

    #[test]
    fn install_writes_the_bundled_skill_and_reports_it_up_to_date() {
        let home = Home::new();
        let folder = "~/.claude/skills/mango";
        assert_eq!(status(&home.0, folder).unwrap().state, SkillState::Missing);
        let installed = install(&home.0, folder).unwrap();
        assert_eq!(installed.state, SkillState::Current);
        let path = home.0.join(".claude/skills/mango/SKILL.md");
        assert_eq!(installed.path, path.display().to_string());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), BUNDLED);
        assert!(!home.0.join(".claude/skills/mango/SKILL.md.new").exists());
    }

    #[test]
    fn an_edited_copy_is_different_until_it_is_installed_again() {
        let home = Home::new();
        let folder = home.0.join("agents/mango").display().to_string();
        install(&home.0, &folder).unwrap();
        std::fs::write(home.0.join("agents/mango/SKILL.md"), "edited").unwrap();
        assert_eq!(
            status(&home.0, &folder).unwrap().state,
            SkillState::Different
        );
        assert_eq!(
            install(&home.0, &folder).unwrap().state,
            SkillState::Current
        );
    }

    #[test]
    fn relative_or_parent_folders_are_refused() {
        let home = Home::new();
        for folder in [
            "skills/mango",
            "~/../outside",
            "/tmp/../etc",
            "~",
            "/tmp/a\0b",
        ] {
            assert!(
                matches!(install(&home.0, folder), Err(HostError::Folder(_))),
                "{folder} was accepted"
            );
        }
    }

    #[test]
    fn a_folder_that_is_a_file_fails_without_writing() {
        let home = Home::new();
        std::fs::write(home.0.join("taken"), "file").unwrap();
        assert!(matches!(install(&home.0, "~/taken"), Err(HostError::Io(_))));
        assert_eq!(
            std::fs::read_to_string(home.0.join("taken")).unwrap(),
            "file"
        );
    }

    #[test]
    fn a_skill_file_that_is_a_symlink_is_refused() {
        let home = Home::new();
        std::fs::create_dir_all(home.0.join("mango")).unwrap();
        std::fs::write(home.0.join("elsewhere"), "kept").unwrap();
        std::os::unix::fs::symlink(home.0.join("elsewhere"), home.0.join("mango/SKILL.md"))
            .unwrap();
        assert!(matches!(
            install(&home.0, "~/mango"),
            Err(HostError::NotAFile(_))
        ));
        assert_eq!(
            std::fs::read_to_string(home.0.join("elsewhere")).unwrap(),
            "kept"
        );
    }

    #[test]
    fn a_skill_path_that_is_a_directory_is_different_without_reading() {
        let home = Home::new();
        std::fs::create_dir_all(home.0.join("mango/SKILL.md")).unwrap();
        assert_eq!(
            status(&home.0, "~/mango").unwrap().state,
            SkillState::Different
        );
    }
}
