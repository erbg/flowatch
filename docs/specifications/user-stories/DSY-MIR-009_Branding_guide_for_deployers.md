# DSY-MIR-009: Branding guide for deployers

> **User Story ID**: DSY-MIR-009
> **Persona**: MIR
> **Epic**: 41 — Company Branding and Display Preferences
> **Milestone**: 1.1.0
> **Source**: `_bmad-output/planning-artifacts/epics.md` (story 41.6)
> **State**: backlog
> **Labels**: type:user-story, state:backlog, area:dsy, release:1.1.0


As Mira (deploying Flowatch for my team), I want one guide with working examples, so that I can brand Flowatch without reading source code. Per FR-65, FR-66, J5.

**Acceptance Criteria:**

**Given** `docs/deployment-guide.md`
**Then** a "Branding and display defaults" section lists every field, its accepted values and its default, with the shipped file and a company example, including `showName: false`.

**And** it explains that a mount replaces the whole `/brand/` directory and that omitted fields use the Flowatch defaults.

**And** it shows a Docker Compose mount, a Kubernetes ConfigMap and a plain static host; the Compose example was run as written.

**And** it states that the file is public and must not hold credentials, that hiding endpoints is a display preference and not access control, and that Flowatch credits remain in About.

**And** the stale statement "There is no committed production Dockerfile or CI pipeline" in that guide and the "no server-side config to mount" comment in the `Dockerfile` are corrected.

**And** `docs/index.md`, `docs/claude/design-system.md` and `docs/claude/api-layer.md` match the shipped behaviour.
