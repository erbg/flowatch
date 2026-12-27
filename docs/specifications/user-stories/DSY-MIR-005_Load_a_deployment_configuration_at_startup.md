# DSY-MIR-005: Load a deployment configuration at startup

> **User Story ID**: DSY-MIR-005
> **Persona**: MIR
> **Epic**: 41 — Company Branding and Display Preferences
> **Milestone**: 1.1.0
> **Source**: `_bmad-output/planning-artifacts/epics.md` (story 41.2)
> **State**: backlog
> **Labels**: type:user-story, state:backlog, area:dsy, release:1.1.0


As Mira (deploying Flowatch for my team), I want the published image to read its brand and defaults from a file I can replace, so that I can adapt it without rebuilding. Per FR-66, FR-67 (name), NFR-9, ADR-013.

**Acceptance Criteria:**

**Given** a configured `name`
**Then** the sidebar and every browser title use it (`Tasks · Acme Workflow`).

**Given** the unmodified image
**When** Flowatch starts
**Then** it reads the shipped Flowatch configuration from `/brand/`, nothing changes visibly and the console shows no error or warning.

**Given** my directory is mounted at `/usr/share/nginx/html/brand`
**When** I edit the file and reload the page
**Then** the new values are read, because nginx serves `/brand/` with `no-cache`.

**Given** the file is missing, invalid JSON, an HTML page, or slower than 1 second
**Then** Flowatch starts with the bundled Flowatch defaults; every case except a missing file logs one warning.

**Given** one invalid or unknown field
**Then** a warning names it and all valid fields still apply.

**Given** the connection uses Basic, Bearer or OIDC
**Then** the configuration is loaded before the first render in each case.

**And** a guard test fails when the shipped file and the bundled defaults differ. The shipped file starts with `brand.name`, the only field this story supports; Stories 41.3 to 41.5 each add theirs.

**And** the unused `/branding/` nginx location is removed, after confirming that the build serves nothing from it.

**And** `check-fetch-funnel.sh` passes with one documented `p-001-allow`; `CONTRIBUTING.md` describes the exception.

**And** a scripted check against the **built image** covers three cases (shipped default, company mount, mount without the file), because the e2e suite does not run nginx. It runs in the CI `image` job, after the amd64 image is loaded, on pull requests and before any push. That job is not a required check, so a failure is visible and stops publishing but does not block a merge.
