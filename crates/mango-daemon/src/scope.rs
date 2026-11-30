use std::fmt::Display;

const SCOPE_SUFFIX_BYTES: usize = 4;

pub fn random_hex<const BYTES: usize>() -> Result<String, getrandom::Error> {
    let mut bytes = [0_u8; BYTES];
    getrandom::fill(&mut bytes)?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

pub fn under_systemd() -> bool {
    std::env::var_os("INVOCATION_ID").is_some()
}

pub fn scope_unit(prefix: &str, owner: impl Display) -> Result<String, getrandom::Error> {
    Ok(format!(
        "{prefix}{owner}-{}",
        random_hex::<SCOPE_SUFFIX_BYTES>()?
    ))
}

pub fn scope_args(unit: &str) -> [String; 6] {
    [
        "--user".to_owned(),
        "--scope".to_owned(),
        "--quiet".to_owned(),
        "--collect".to_owned(),
        format!("--unit={unit}"),
        "--".to_owned(),
    ]
}

pub fn owner_of_scope<'a>(cgroup: &'a str, prefix: &str) -> Option<&'a str> {
    cgroup.split('/').find_map(|unit| {
        let (owner, _) = unit
            .strip_suffix(".scope")?
            .strip_prefix(prefix)?
            .split_once('-')?;
        Some(owner)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const APP: &str = "/user.slice/user-1000.slice/user@1000.service/app.slice";

    #[test]
    fn a_scope_unit_names_its_owner_in_its_cgroup_and_below() {
        let unit = scope_unit("mango-x-", 42).unwrap();
        assert_eq!(scope_args(&unit)[4], format!("--unit={unit}"));
        for cgroup in [
            format!("{APP}/{unit}.scope"),
            format!("{APP}/{unit}.scope/x"),
        ] {
            assert_eq!(owner_of_scope(&cgroup, "mango-x-"), Some("42"), "{cgroup}");
        }
        assert_eq!(
            owner_of_scope(&format!("{APP}/{unit}.scope"), "mango-y-"),
            None
        );
        assert_eq!(
            owner_of_scope(&format!("{APP}/mango.service"), "mango-x-"),
            None
        );
    }
}
