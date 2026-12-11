use std::collections::BTreeMap;
use std::iter::Peekable;

use serde::Deserialize;
use serde_json::{Map, Value};

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct FlagMeta {
    pub path: Vec<String>,
    pub rest: String,
    #[serde(default)]
    pub flags: BTreeMap<String, String>,
    #[serde(default)]
    pub lists: BTreeMap<String, String>,
}

impl FlagMeta {
    pub(crate) fn meta(&self, args: &[String], locked: bool) -> Result<Option<Value>, String> {
        let mut options = self.options(args)?;
        if locked {
            options.remove(&self.rest);
        }
        Ok((!options.is_empty()).then(|| {
            self.path
                .iter()
                .rev()
                .fold(Value::Object(options), |inner, key| {
                    Value::Object(Map::from_iter([(key.clone(), inner)]))
                })
        }))
    }

    fn options(&self, args: &[String]) -> Result<Map<String, Value>, String> {
        let mut options = Map::new();
        let mut rest = Map::new();
        let mut tokens = args.iter().peekable();
        while let Some(token) = tokens.next() {
            let (name, inline) = token
                .strip_prefix("--")
                .filter(|flag| !flag.is_empty() && !flag.starts_with('='))
                .map(|flag| match flag.split_once('=') {
                    Some((name, value)) => (name, Some(value.to_owned())),
                    None => (flag, None),
                })
                .ok_or_else(|| {
                    format!("additional parameters: expected a --flag, found {token}")
                })?;
            let value = inline.or_else(|| operand(&mut tokens));
            if let Some(key) = self.lists.get(name) {
                let mut values = vec![Value::String(value.ok_or_else(|| needs_value(name))?)];
                while let Some(next) = operand(&mut tokens) {
                    values.push(Value::String(next));
                }
                if let Value::Array(all) = options
                    .entry(key.clone())
                    .or_insert_with(|| Value::Array(Vec::new()))
                {
                    all.extend(values);
                }
            } else if let Some(key) = self.flags.get(name) {
                let value = value.ok_or_else(|| needs_value(name))?;
                options.insert(key.clone(), typed(&value, name)?);
            } else {
                if rest
                    .insert(name.to_owned(), value.map_or(Value::Null, Value::String))
                    .is_some()
                {
                    return Err(format!("--{name} is given twice"));
                }
            }
        }
        if !rest.is_empty() {
            options.insert(self.rest.clone(), Value::Object(rest));
        }
        Ok(options)
    }
}

fn operand<'a>(tokens: &mut Peekable<impl Iterator<Item = &'a String>>) -> Option<String> {
    tokens.next_if(|next| !next.starts_with("--")).cloned()
}

fn needs_value(flag: &str) -> String {
    format!("--{flag} needs a value")
}

fn typed(value: &str, flag: &str) -> Result<Value, String> {
    if value.trim_start().starts_with('{') {
        serde_json::from_str::<Value>(value)
            .map_err(|error| format!("--{flag} is not valid JSON: {error}"))
    } else {
        Ok(Value::String(value.to_owned()))
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::providers::split_args;

    fn mapping() -> FlagMeta {
        toml::from_str(
            r#"
            path = ["agent", "options"]
            rest = "extraArgs"

            [flags]
            settings = "settings"
            model = "model"
            effort = "effort"
            agent = "agent"

            [lists]
            add-dir = "additionalDirectories"
            "#,
        )
        .unwrap()
    }

    fn meta(args: &str) -> Result<Value, String> {
        mapping()
            .meta(&split_args(args).unwrap(), false)
            .map(|meta| meta.unwrap_or(Value::Null))
    }

    #[test]
    fn named_flags_become_options_and_the_rest_become_extra_args() {
        assert_eq!(
            meta("--settings /a/zai.json --model glm-5.3-flash --effort max --agent reviewer")
                .unwrap(),
            json!({ "agent": { "options": {
                "settings": "/a/zai.json",
                "model": "glm-5.3-flash",
                "effort": "max",
                "agent": "reviewer",
            } } })
        );
        assert_eq!(
            meta(
                "--model=glm-5 --verbose --max-turns 3 --append-system-prompt='two words' --debug"
            )
            .unwrap(),
            json!({ "agent": { "options": {
                "model": "glm-5",
                "extraArgs": {
                    "verbose": null,
                    "max-turns": "3",
                    "append-system-prompt": "two words",
                    "debug": null,
                },
            } } })
        );
    }

    #[test]
    fn add_dir_collects_every_value_and_every_use() {
        assert_eq!(
            meta("--add-dir /a /b --add-dir=/c --model m").unwrap()["agent"]["options"],
            json!({ "additionalDirectories": ["/a", "/b", "/c"], "model": "m" })
        );
    }

    #[test]
    fn inline_settings_json_is_sent_as_an_object() {
        assert_eq!(
            meta(r#"--settings '{"env":{"A":"1"}}'"#).unwrap()["agent"]["options"]["settings"],
            json!({ "env": { "A": "1" } })
        );
        assert!(
            meta(r#"--settings '{"env":'"#)
                .unwrap_err()
                .contains("--settings is not valid JSON")
        );
    }

    #[test]
    fn dangling_or_stray_tokens_are_refused() {
        for args in [
            "--model",
            "--settings --model x",
            "--add-dir",
            "stray",
            "-m x",
            "--",
            "--=x",
        ] {
            assert!(meta(args).is_err(), "{args}");
        }
        assert_eq!(meta("").unwrap(), Value::Null);
    }

    #[test]
    fn a_lockdown_keeps_only_the_named_flags_and_drops_every_pass_through_flag() {
        let args = split_args(
            "--tools default --permission-mode bypassPermissions --mcp-config x.json --model m --add-dir /a",
        )
        .unwrap();
        assert_eq!(
            mapping().meta(&args, true).unwrap().unwrap(),
            json!({ "agent": { "options": { "model": "m", "additionalDirectories": ["/a"] } } })
        );
        assert_eq!(
            mapping()
                .meta(&split_args("--verbose").unwrap(), true)
                .unwrap(),
            None
        );
    }

    #[test]
    fn a_pass_through_flag_given_twice_is_refused() {
        assert!(
            meta("--plugin-dir a --plugin-dir b")
                .unwrap_err()
                .contains("--plugin-dir is given twice")
        );
    }
}
