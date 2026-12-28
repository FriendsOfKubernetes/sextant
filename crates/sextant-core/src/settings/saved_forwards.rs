//! Saved port forwards of a cluster (#430, ADR-0176): started again, on the same local ports, when the cluster connects.
//! Written by the window; carried over by a context rename and dropped with a deleted context like the rest of
//! `ClusterSettings`.
//!
//! Read leniently like the other frontend-written settings: a value that is not a list reads as none, and an entry
//! that is not a forward, a repeated one and the ones past [`MAX_SAVED_FORWARDS`] are left out instead of failing the
//! file.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::portforward::ForwardTarget;

/// Saved forwards kept per cluster.
pub const MAX_SAVED_FORWARDS: usize = 100;

/// The longest name of a Kubernetes object (a DNS-1123 subdomain).
const MAX_NAME: usize = 253;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SavedForward {
    pub target: ForwardTarget,
    pub remote_port: u16,
    pub local_port: u16,
    /// Stopped by the user: kept in the list, not started on connect.
    #[serde(default)]
    pub paused: bool,
}

impl SavedForward {
    /// The same forward, whether paused or not.
    fn same(&self, other: &Self) -> bool {
        self.target == other.target
            && self.remote_port == other.remote_port
            && self.local_port == other.local_port
    }

    fn is_valid(&self) -> bool {
        let (ForwardTarget::Pod { namespace, name } | ForwardTarget::Service { namespace, name }) =
            &self.target;
        let named = |text: &str| {
            !text.is_empty()
                && text.len() <= MAX_NAME
                && text
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'.')
        };
        named(namespace) && named(name) && self.remote_port > 0 && self.local_port > 0
    }
}

/// Reads a stored `savedForwards` leniently (see the module's header); `None` when nothing is left.
pub fn read(value: &serde_json::Value) -> Option<Vec<SavedForward>> {
    let mut forwards: Vec<SavedForward> = Vec::new();
    for entry in value.as_array()? {
        if forwards.len() == MAX_SAVED_FORWARDS {
            break;
        }
        let Ok(forward) = SavedForward::deserialize(entry) else {
            continue;
        };
        if forward.is_valid() && !forwards.iter().any(|f| f.same(&forward)) {
            forwards.push(forward);
        }
    }
    (!forwards.is_empty()).then_some(forwards)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::AppSettings;
    use serde_json::json;

    fn web(local_port: u16) -> serde_json::Value {
        json!({
            "target": { "type": "service", "namespace": "demo", "name": "web" },
            "remotePort": 80, "localPort": local_port, "paused": false
        })
    }

    #[test]
    fn what_is_not_a_forward_is_left_out_and_the_rest_is_kept_in_order() {
        let mut paused = web(8081);
        paused["paused"] = json!(true);
        let mut no_flag = web(8082);
        no_flag.as_object_mut().unwrap().remove("paused");
        let stored = json!([
            web(8080),
            web(8080),
            paused,
            no_flag,
            web(0),
            7,
            { "target": { "type": "node", "name": "n" }, "remotePort": 1, "localPort": 1 },
            { "target": { "type": "pod", "namespace": "demo", "name": "../x" }, "remotePort": 1, "localPort": 1 },
            { "target": { "type": "pod", "namespace": "demo", "name": "x" }, "remotePort": 70000, "localPort": 1 },
        ]);
        let kept = read(&stored).unwrap();
        assert_eq!(
            kept.iter()
                .map(|f| (f.local_port, f.paused))
                .collect::<Vec<_>>(),
            [(8080, false), (8081, true), (8082, false)]
        );
    }

    #[test]
    fn nothing_usable_reads_as_none_and_the_list_is_capped() {
        assert_eq!(read(&json!({})), None);
        assert_eq!(read(&json!([])), None);
        assert_eq!(read(&json!([null])), None);
        let many: Vec<_> = (1..=150).map(web).collect();
        assert_eq!(read(&json!(many)).unwrap().len(), MAX_SAVED_FORWARDS);
    }

    #[test]
    fn a_cluster_keeps_its_forwards_and_a_bad_value_does_not_fail_the_file() {
        let settings: AppSettings = serde_json::from_value(json!({ "clusters": {
            "a": { "savedForwards": [web(8080)] },
            "b": { "displayName": "B", "savedForwards": "none" }
        }}))
        .unwrap();
        assert_eq!(settings.clusters["b"].display_name.as_deref(), Some("B"));
        assert_eq!(settings.clusters["b"].saved_forwards, None);
        let written = serde_json::to_value(&settings).unwrap();
        assert_eq!(
            written["clusters"]["a"]["savedForwards"],
            json!([web(8080)])
        );
        assert!(written["clusters"]["b"].get("savedForwards").is_none());
        let back: AppSettings = serde_json::from_value(written).unwrap();
        assert_eq!(back.clusters["a"], settings.clusters["a"]);
    }
}
