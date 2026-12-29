# DSY-MIR-006: Deployment defaults for look, theme, density and chips

> **User Story ID**: DSY-MIR-006
> **Persona**: MIR
> **Epic**: 41 — Company Branding and Display Preferences
> **Milestone**: 1.1.0
> **Source**: `_bmad-output/planning-artifacts/epics.md` (story 41.3)
> **State**: backlog
> **Labels**: type:user-story, state:backlog, area:dsy, release:1.1.0


As Mira (deploying Flowatch for my team), I want to choose the display settings new users start with, so that colleagues get a suitable screen without configuring anything. Per FR-66, Pattern P-007.

**Acceptance Criteria:**

**Given** `defaults` in the configuration and a user without saved choices
**Then** the first render uses them, without a visible switch from the built-in ones.

**Given** a user changed only the density
**When** the deployer later changes the default theme
**Then** the user gets the new theme and keeps their density.

**Given** saved preferences from an earlier version (`flowatch.tweaks.v1`)
**When** Flowatch starts
**Then** values that differ from the built-in defaults are kept as user choices in `flowatch.tweaks.v2`, and the v1 entry is left untouched.

**Given** `showEndpoints: false`
**When** a user switches the chips on
**Then** that choice survives reloads.

**Given** saved display choices
**When** the user selects **Reset to defaults** in the TweaksPanel
**Then** all choices are discarded and the deployment defaults apply at once; connection settings are not touched, and the v1 entry is not migrated again.

**And** the existing tests and e2e helpers that use the v1 key are updated.
