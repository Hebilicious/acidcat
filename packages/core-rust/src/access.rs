use std::collections::HashMap;
use std::sync::{Arc, OnceLock};

use serde_json::Value;

use crate::facts_generated::PUBLIC_ACCESS;
use crate::{CallFailure, Kind};

pub type Guard<C> = Arc<dyn Fn(&C) -> Result<(), CallFailure> + Send + Sync>;
pub(crate) type Cache = HashMap<String, OnceLock<Result<(), CallFailure>>>;

pub(crate) struct Authorization<C> {
    pub names: Option<Vec<String>>,
    pub scopes: HashMap<String, Guard<C>>,
    pub guards: HashMap<String, Vec<Guard<C>>>,
}

impl<C> Authorization<C> {
    pub fn new() -> Self {
        Self {
            names: None,
            scopes: HashMap::new(),
            guards: HashMap::new(),
        }
    }

    pub fn cache(&self) -> Cache {
        self.names
            .iter()
            .flatten()
            .map(|name| (name.clone(), OnceLock::new()))
            .collect()
    }

    pub fn check(
        &self,
        ctx: &C,
        cache: &Cache,
        access: Option<&Value>,
        id: Option<&str>,
    ) -> Result<(), CallFailure> {
        let denied = || CallFailure::new(Kind::Forbidden, "Access denied.");
        match access {
            None if self.names.is_none() => {}
            Some(Value::String(name)) if name == PUBLIC_ACCESS => {}
            Some(Value::String(name)) => {
                let result = cache.get(name).ok_or_else(denied)?;
                result
                    .get_or_init(|| self.scopes.get(name).ok_or_else(denied)?(ctx))
                    .clone()?;
            }
            Some(Value::Object(map)) if map.len() == 1 => {
                if let Some(Value::Array(all)) = map.get("all") {
                    if all.is_empty() {
                        return Err(denied());
                    }
                    for child in all {
                        self.check(ctx, cache, Some(child), None)?;
                    }
                } else if let Some(Value::Array(any)) = map.get("any") {
                    let mut failure = None;
                    for child in any {
                        match self.check(ctx, cache, Some(child), None) {
                            Ok(()) => {
                                failure = None;
                                break;
                            }
                            Err(err) if failure.is_none() || err.kind == Kind::Unauthenticated => {
                                failure = Some(err)
                            }
                            Err(_) => {}
                        }
                    }
                    if any.is_empty() {
                        return Err(denied());
                    }
                    if let Some(err) = failure {
                        return Err(err);
                    }
                } else {
                    return Err(denied());
                }
            }
            _ => return Err(denied()),
        }
        if let Some(guards) = id.and_then(|key| self.guards.get(key)) {
            for guard in guards {
                guard(ctx)?;
            }
        }
        Ok(())
    }
}

#[test]
fn access_model() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let fixture: Value =
        serde_json::from_str(include_str!("../tests/fixtures/access_cases.json")).unwrap();
    for item in fixture["cases"].as_array().unwrap() {
        let mut auth = Authorization::<AtomicUsize>::new();
        let names = ["member", "editor", "owner"];
        auth.names = Some(names.map(String::from).to_vec());
        for name in names {
            let value = item[name].clone();
            auth.scopes.insert(
                name.into(),
                Arc::new(move |calls| {
                    calls.fetch_add(1, Ordering::Relaxed);
                    if value == "allow" {
                        Ok(())
                    } else {
                        Err(CallFailure::new(
                            serde_json::from_value(value.clone()).unwrap(),
                            "Denied.",
                        ))
                    }
                }),
            );
        }
        auth.guards.insert(
            "change".into(),
            vec![
                Arc::new(|_| Ok(())),
                Arc::new(|_| Err(CallFailure::new(Kind::RateLimited, "Slow down."))),
                Arc::new(|_| panic!("guard after denial")),
            ],
        );
        let cache = auth.cache();
        let calls = AtomicUsize::new(0);
        let check = |id| {
            auth.check(&calls, &cache, fixture.get("access"), id)
                .map_or_else(|failure| failure.kind.as_str(), |()| "allow")
        };
        assert_eq!(check(None), item["result"]);
        let expected = item["result"].as_str().unwrap();
        assert_eq!(
            check(Some("change")),
            if expected == "allow" {
                "rate-limited"
            } else {
                expected
            }
        );
        assert_eq!(calls.load(Ordering::Relaxed) as u64, item["calls"]);
    }
}
