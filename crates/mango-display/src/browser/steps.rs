use mango_protocol::bots::{BrowserStep, BrowserWait};

pub const MAX_STEPS: usize = 25;
pub const MAX_WAIT_MS: u32 = 15_000;
pub const DEFAULT_WAIT_MS: u32 = 5_000;
pub const MAX_SLEEP_MS: u32 = 10_000;
pub const MAX_SCROLL: u8 = 20;
pub const DEFAULT_SCROLL: u8 = 5;

pub fn validate(steps: &[BrowserStep]) -> Result<(), String> {
    if steps.is_empty() {
        return Err("give at least one step".to_owned());
    }
    if steps.len() > MAX_STEPS {
        return Err(format!(
            "give at most {MAX_STEPS} steps per call, got {}",
            steps.len()
        ));
    }
    for (index, step) in steps.iter().enumerate() {
        check(step).map_err(|reason| format!("step {} ({}): {reason}", index + 1, step.label()))?;
    }
    Ok(())
}

fn check(step: &BrowserStep) -> Result<(), String> {
    match step {
        BrowserStep::Click { element }
        | BrowserStep::DoubleClick { element }
        | BrowserStep::Hover { element }
        | BrowserStep::Fill { element, .. }
        | BrowserStep::Select { element, .. } => element_ref(element),
        BrowserStep::Type { element, text } => {
            element.as_deref().map_or(Ok(()), element_ref)?;
            if text.is_empty() {
                return Err("text is empty".to_owned());
            }
            Ok(())
        }
        BrowserStep::Press { key } if key.trim().is_empty() => Err("key is empty".to_owned()),
        BrowserStep::Scroll {
            amount, element, ..
        } => {
            if amount.is_some_and(|amount| !(1..=MAX_SCROLL).contains(&amount)) {
                return Err(format!("amount must be 1 to {MAX_SCROLL}"));
            }
            element.as_deref().map_or(Ok(()), element_ref)
        }
        BrowserStep::Wait { until, timeout_ms } => {
            if timeout_ms.is_some_and(|timeout| timeout == 0 || timeout > MAX_WAIT_MS) {
                return Err(format!("timeout_ms must be 1 to {MAX_WAIT_MS}"));
            }
            match until {
                BrowserWait::Ms(ms) if *ms == 0 || *ms > MAX_SLEEP_MS => {
                    Err(format!("ms must be 1 to {MAX_SLEEP_MS}"))
                }
                BrowserWait::ElementGone(element) => element_ref(element),
                BrowserWait::Text(text) | BrowserWait::Selector(text) if text.trim().is_empty() => {
                    Err("nothing to wait for".to_owned())
                }
                _ => Ok(()),
            }
        }
        BrowserStep::Extract { element, selector } => match (element, selector) {
            (Some(_), Some(_)) => Err("give element or selector, not both".to_owned()),
            (Some(element), None) => element_ref(element),
            _ => Ok(()),
        },
        BrowserStep::Navigate { url } if url.trim().is_empty() => Err("url is empty".to_owned()),
        BrowserStep::TabSwitch { index: 0 } | BrowserStep::TabClose { index: Some(0) } => {
            Err("tab numbers start at 1".to_owned())
        }
        _ => Ok(()),
    }
}

fn element_ref(element: &str) -> Result<(), String> {
    let is_ref = element.strip_prefix('e').is_some_and(|digits| {
        !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit())
    });
    if is_ref {
        Ok(())
    } else {
        Err(format!(
            "{element:?} is not an element ref like e12 from browser_snapshot"
        ))
    }
}

#[cfg(test)]
mod tests {
    use mango_protocol::bots::ScrollDirection;

    use super::*;

    fn click(element: &str) -> BrowserStep {
        BrowserStep::Click {
            element: element.to_owned(),
        }
    }

    #[test]
    fn a_batch_names_the_first_bad_step() {
        let steps = vec![
            click("e1"),
            BrowserStep::Fill {
                element: "#email".to_owned(),
                value: String::new(),
            },
            click("nope"),
        ];
        assert_eq!(
            validate(&steps),
            Err("step 2 (fill #email): \"#email\" is not an element ref like e12 from browser_snapshot".to_owned())
        );
    }

    #[test]
    fn batches_are_bounded() {
        assert_eq!(validate(&[]), Err("give at least one step".to_owned()));
        let many = vec![click("e1"); MAX_STEPS + 1];
        assert!(validate(&many).unwrap_err().contains("at most 25 steps"));
        assert_eq!(validate(&vec![click("e1"); MAX_STEPS]), Ok(()));
    }

    #[test]
    fn waits_scrolls_and_tabs_stay_in_range() {
        for (step, reason) in [
            (
                BrowserStep::Wait {
                    until: BrowserWait::Ms(MAX_SLEEP_MS + 1),
                    timeout_ms: None,
                },
                "ms must be 1 to 10000",
            ),
            (
                BrowserStep::Wait {
                    until: BrowserWait::Idle,
                    timeout_ms: Some(MAX_WAIT_MS + 1),
                },
                "timeout_ms must be 1 to 15000",
            ),
            (
                BrowserStep::Wait {
                    until: BrowserWait::ElementGone("spinner".to_owned()),
                    timeout_ms: None,
                },
                "is not an element ref",
            ),
            (
                BrowserStep::Scroll {
                    direction: ScrollDirection::Down,
                    amount: Some(0),
                    element: None,
                },
                "amount must be 1 to 20",
            ),
            (
                BrowserStep::TabSwitch { index: 0 },
                "tab numbers start at 1",
            ),
            (
                BrowserStep::Extract {
                    element: Some("e1".to_owned()),
                    selector: Some("main".to_owned()),
                },
                "not both",
            ),
            (
                BrowserStep::Type {
                    element: None,
                    text: String::new(),
                },
                "text is empty",
            ),
        ] {
            let error = validate(std::slice::from_ref(&step)).unwrap_err();
            assert!(error.contains(reason), "{step:?}: {error}");
        }
        assert_eq!(
            validate(&[
                BrowserStep::Wait {
                    until: BrowserWait::Text("Saved".to_owned()),
                    timeout_ms: Some(MAX_WAIT_MS),
                },
                BrowserStep::Extract {
                    element: None,
                    selector: Some("main".to_owned()),
                },
                BrowserStep::Back,
                BrowserStep::TabClose { index: None },
            ]),
            Ok(())
        );
    }
}
