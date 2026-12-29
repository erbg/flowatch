# DSY-MIR-008: Brand accent colour

> **User Story ID**: DSY-MIR-008
> **Persona**: MIR
> **Epic**: 41 — Company Branding and Display Preferences
> **Milestone**: 1.1.0
> **Source**: `_bmad-output/planning-artifacts/epics.md` (story 41.5)
> **State**: backlog
> **Labels**: type:user-story, state:backlog, area:dsy, release:1.1.0


As Mira (deploying Flowatch for my team), I want our brand colour as the accent, so that the interface matches our other tools. Per FR-68, NFR-16, ADR-005, Pattern P-008.

**Acceptance Criteria:**

**Given** one accent for all looks
**Then** `--accent` and `--accent-fg` use it in all three looks, and `--accent-soft` uses `soft` or is derived from the accent; selected rows, buttons and focus rings carry no leftover hue from the look.

**Given** an accent for a single look
**Then** it applies to that look only and takes precedence over an accent for all looks.

**Given** a look or theme without a configured accent
**Then** it keeps the Flowatch accent.

**Given** the shipped configuration
**Then** all six look × theme combinations render exactly today's colours, and the guard test compares the file with `tokens.css`.

**Given** a user picks another palette
**Then** it wins and the Flowatch `--accent-soft` and `--accent-fg` of the look return, as today; choosing "Default" restores the configured accent.

**Given** the text on the accent, the accent as text on the page background, or normal text on `soft` is below 4.5:1 in any look
**Then** a warning names the look, the theme, the colour pair, the ratio and the required value, and the colour is still applied.

**And** colours are accepted as hex or `oklch()`; anything else is an invalid field (Story 41.2).

**And** unit tests cover the contrast calculation for all six look × theme combinations, and an e2e test asserts computed colours in each look.
