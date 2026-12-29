# DSY-MIR-007: Brand name, logos and favicon

> **User Story ID**: DSY-MIR-007
> **Persona**: MIR
> **Epic**: 41 — Company Branding and Display Preferences
> **Milestone**: 1.1.0
> **Source**: `_bmad-output/planning-artifacts/epics.md` (story 41.4)
> **State**: backlog
> **Labels**: type:user-story, state:backlog, area:dsy, release:1.1.0


As Mira (deploying Flowatch for my team), I want our logo and icon in the interface, so that colleagues recognise it as our tool. Per FR-67, NFR-9, NFR-20, NFR-30, ADR-013.

**Acceptance Criteria:**

**Given** light and dark logos
**When** the theme changes
**Then** the matching logo is shown at the existing mark height without distortion and never wider than the sidebar; with only one logo, it is used in both themes.

**Given** `showName` is absent or `true`
**Then** the name is shown as text beside the logo and the logo is decorative for screen readers.

**Given** `showName: false`
**Then** only the logo is shown, with the product name as its accessible name; browser titles still use the name. If the logo cannot be loaded, the name replaces it.

**Given** the shipped configuration
**Then** it points to a light and a dark Flowatch mark and the Flowatch favicon in `/brand/`. All three files use fixed colours: the editorial terracotta, with a line colour readable on that theme for the marks and on light and dark browser tabs for the favicon.

**Given** an asset path that resolves to another origin or uses `data:` or `javascript:`
**Then** it is rejected with a warning and no request is made.

**Given** a logo or favicon that cannot be loaded
**Then** a warning is logged and the bundled Flowatch asset is used, except where `showName: false` shows the name instead.

**Given** any brand
**When** the page loads
**Then** neither the sidebar, the tab title nor the tab icon shows the Flowatch brand first; `index.html` therefore carries a neutral title and icon until the configuration is known.

**Given** any brand
**Then** the About tab still shows the Flowatch name, version, licence and credits, and the bpmn.io marks stay visible. The version drift banner keeps the name Flowatch, because it describes the software.

**Given** the Flowatch name and logo
**Then** the sidebar tag shows the real version from `__APP_VERSION__` instead of `v1.0.0`; with a different name or logo, or with the name hidden, the tag is hidden. The build footer stays in both cases.

**And** visual snapshots mask the version tag so that a release does not break them.
