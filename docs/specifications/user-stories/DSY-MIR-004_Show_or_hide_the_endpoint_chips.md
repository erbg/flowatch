# DSY-MIR-004: Show or hide the endpoint chips

> **User Story ID**: DSY-MIR-004
> **Persona**: MIR
> **Epic**: 41 — Company Branding and Display Preferences
> **Milestone**: 1.1.0
> **Source**: `_bmad-output/planning-artifacts/epics.md` (story 41.1)
> **State**: backlog
> **Labels**: type:user-story, state:backlog, area:dsy, release:1.1.0


As Mira (an operator who works with instances, not with the REST API), I want to hide the endpoint chips under the page titles, so that screens show only what I need. Per FR-65, Pattern P-007.

**Acceptance Criteria:**

**Given** no saved preference
**When** I open any screen
**Then** the chips are shown as today.

**Given** the TweaksPanel
**When** I switch **Show endpoints** off
**Then** the chips disappear at once on every screen without leaving an empty gap, and stay hidden after a reload.

**Given** the chips are hidden
**When** I open the API Inspector
**Then** all calls are logged and listed as before.

**Given** keyboard or screen-reader use
**Then** the control is a labelled switch that announces its state.

**And** unit tests cover both states, and one e2e test covers toggling, navigating and reloading.
