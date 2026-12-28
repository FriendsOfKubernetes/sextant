//! Values of Kubernetes Secrets, read only on an explicit request: the watch and `resource_get` send Secrets
//! without their values.

use sextant_core::resources;
use sextant_core::{ClusterId, CoreError, ObjectRef};
use tauri::State;

use super::kubeconfig::clipboard_failed;
use crate::state::AppState;

/// The value of one key of a Secret, decoded from base64 as UTF-8 text; a binary value is `invalid` with its size.
#[tauri::command]
pub async fn secret_value(
    state: State<'_, AppState>,
    cluster_id: ClusterId,
    namespace: String,
    name: String,
    key: String,
) -> Result<String, CoreError> {
    resources::secret_value(&state.clusters, &cluster_id, &namespace, &name, &key).await
}

/// Puts the value of one key of a Secret on the clipboard (#431, ADR-0177), read as [`secret_value`] reads it. Written
/// from here: the value does not cross into the window, and WebKit refuses a clipboard write that comes after an
/// awaited answer. Marked as a secret, so clipboard managers that know the mark keep no history of it; not cleared later,
/// the user asked for it. An error never carries the value.
#[tauri::command]
pub async fn secret_copy<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, AppState>,
    cluster_id: ClusterId,
    namespace: String,
    name: String,
    key: String,
) -> Result<(), CoreError> {
    use tauri::Manager;
    let value =
        resources::secret_value(&state.clusters, &cluster_id, &namespace, &name, &key).await?;
    app.try_state::<tauri_plugin_clipboard_manager::Clipboard<R>>()
        .ok_or_else(clipboard_failed)?
        .write_secret(value.as_str())
        .map_err(|_| clipboard_failed())
}

/// The whole object, values included — only for editing a Secret.
#[tauri::command]
pub async fn resource_get_full(
    state: State<'_, AppState>,
    cluster_id: ClusterId,
    _ref: ObjectRef,
) -> Result<serde_json::Value, CoreError> {
    resources::get_full(&state.clusters, &cluster_id, &_ref).await
}
