# @local/dsh-disk-clean

Host-only DSH plugin with three Agent tools for safe Windows disk cleanup:

- `disk_scan` — read-only drive + cleanable-cache inventory
- `disk_plan` — build a plan (by ids or by target free space) with a single-use confirm token
- `disk_apply` — execute only with a valid token and `confirm:true`

All paths come from a fixed whitelist in `targets.js`; the agent cannot supply arbitrary paths. Install into the DSH profile with the Plugin Manager (add local plugin directory) or `plugin_manager install_bundle`.
