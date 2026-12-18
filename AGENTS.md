# Project agent instructions

## ShallowSID is the default reference

- Unless the user explicitly asks to deviate, follow ShallowSID's corresponding feature and established patterns for ShallowMOD. Before implementing or changing a feature, inspect the relevant working code and, for UI work, `../shallowsid/AGENTS.md` and the corresponding UI. The sibling checkout is normally at `../shallowsid`; treat it as read-only.
- Prefer adapting and reusing the existing ShallowSID implementation, shared helpers, styling, layout, wording, and behavior over inventing a parallel mechanism. Check how the pieces work together, including their input contracts (for example, whether a dialog accepts plain text or HTML), browser and device fallbacks, and cancellation or error handling. Follow the closest working pattern, not an isolated exception.
- Adapt only what ShallowMOD needs for its own branding, MOD playback, data model, infrastructure, privacy, and security. Preserve license notices and attribution. Do not copy ShallowSID configuration or assumptions that would compromise ShallowMOD's independent services or user data.
- If there is no corresponding ShallowSID implementation, use the closest existing ShallowMOD pattern. If the reference is unavailable, say so rather than claiming it was checked. Explicit user instructions take precedence over this default.

## Verification

- Test the affected behavior and regressions, including applicable browser and device-specific paths. For UI changes, check phone and desktop layouts, accessibility, and relevant dialog states. Report checks that could not be performed. See `README.md` for project-specific test commands.
