# ADR-0174: WebKit's DMA-BUF renderer off on NVIDIA, and a higher open-file limit

## Status

Accepted

## Context

On Linux the window is WebKitGTK, which draws through its DMA-BUF renderer by default since 2.42. Since #278 Sextant
turned that renderer off on NVIDIA drivers older than 495, which have no GBM and showed an empty window.

#428: on Ubuntu 24.04 with WebKitGTK 2.52.6 and NVIDIA 580 (both 580.178 and 580.196), 0.30.8 and 0.30.9 froze within
15 minutes to 1.5 hours. The reporter found the cause: `WebKitWebProcess` leaks `anon_inode:sync_file` descriptors
(NVIDIA's fences) on every surface it creates — about 330 in the first minute, about 50 more on each window resize —
and never closes them. Apps started from the desktop menu get a soft open-file limit of 1024; when it is reached, the
web process can neither create shared memory nor fences (`[nvidia-drm] Attempt to wait on invalid sync FD: -24`), and
the window freezes while the backend runs on. With `WEBKIT_DISABLE_DMABUF_RENDERER=1` the web process held 33
descriptors for over an hour and never froze.

Sextant's code did not cause it: between 0.30.7 and 0.30.8 nothing in the dependencies or in the rendering of the
first view changed, and on WebKitGTK 2.50.4 with NVIDIA 580.178 (an RTX 3080, the web process on the NVIDIA card)
0.30.7 and 0.30.8 both held 33 descriptors with no `sync_file` at all, resizes included. So the leak is most likely
WebKitGTK 2.52's on NVIDIA (confirmed later, see the amendment).

## Decision

- **On any NVIDIA driver** (the `nvidia` kernel module loaded, its version in `/sys/module/nvidia/version` or
  `/proc/driver/nvidia/version`) `main` sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` before any thread starts, unless the
  user has set the variable (`0` keeps the renderer on). This replaces the #278 rule, which it covers.
  `src-tauri/src/webkit.rs`, `disable_dmabuf_on_nvidia`.
- **On Linux** `main` raises the soft `RLIMIT_NOFILE` to 65 536 (or the hard limit, if lower) when it is below that;
  the web process and Sextant's children inherit it. Not the hard limit itself, which is often a million.
  `raise_open_file_limit`.
- `sextant.log` says after the start line what was changed (`start_note`), so a report shows it.

Not chosen: turning the renderer off only for WebKitGTK 2.52 and later (that 2.52 alone leaks is an inference from two
machines, and a leak on a later version would freeze windows again); raising the limit alone (the leak would still
grow, only later).

## Consequences

- On NVIDIA the window is drawn without DMA-BUF, which can be slower on large tables than with it; on a hybrid laptop
  whose window is drawn by the integrated GPU it is turned off too, since the module is loaded. A user who wants it on
  starts Sextant with `WEBKIT_DISABLE_DMABUF_RENDERER=0`.
- A descriptor leak of WebKit's or a driver's on any GPU takes 64 times longer to freeze the window.

## Amendment (0.30.11, confirmed by the reporter)

On the reporter's machine (WebKitGTK 2.52.6, NVIDIA 580.196, X11) 0.30.6 and 0.30.7 leak alike: 82 `sync_file`
descriptors once the window opened, 947 after one resize, and the window froze right after it. Their earlier runs
stayed under 1024 only because the window was barely redrawn. The leak is WebKitGTK 2.52's on NVIDIA and does not
depend on Sextant's version. 0.30.11 (with this decision) logged both changes, ran its web process with
`WEBKIT_DISABLE_DMABUF_RENDERER=1` and a soft limit of 65 536, held 39 descriptors and no `sync_file`, and did not
freeze.
