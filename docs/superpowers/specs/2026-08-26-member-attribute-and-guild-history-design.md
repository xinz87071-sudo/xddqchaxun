# Member Attribute And Guild History Design

## Goal

Extend the guild page with real historical damage bonus and damage reduction data in the member drawer, and allow the guild power history chart to compare the selected guild with one premium local cross-guild target.

## Data Model

`member_daily_history` gains nullable `damage_buff` and `damage_reduction` columns. Database initialization checks `PRAGMA table_info(member_daily_history)` and applies additive `ALTER TABLE` statements for existing databases. Full-member imports write both values only when the member attribute request succeeded. A same-day retry with missing attributes keeps any valid values already stored for that day.

Member history queries return the two nullable values with power, level, and timestamp. Dates collected before this feature remain null and are not backfilled from latest attributes.

## Member Drawer

The existing power and level chart remains unchanged. A second chart titled `增伤 & 减伤变化` is placed beside it on desktop and below it on mobile. It plots only real history values, formats axes and tooltips as percentages, and shares the existing day-range selector. The chart requires at least two dates with a valid damage bonus or damage reduction value; otherwise it shows an insufficient-history state.

## Guild Power Comparison

The existing `GuildCompareDialog` and comparison state are shared by both member distribution and power history. Selecting a guild loads its member data and its history for the active day range. Changing the range refreshes the comparison history. Both sections expose the same compare and cancel actions, so selecting or clearing a comparison in either section updates both.

The power chart uses `#43b992` for the primary guild and `#e1a11a` for the comparison guild, with both names in its legend and tooltip. Comparison remains restricted to the existing premium local cross-guild data path.

## Error Handling

Primary and comparison history keep independent loading and error states. A stale comparison request cannot replace a newer selection. Cancelling a comparison clears the selected guild, its members, history, and error state.

## Verification

Focused Python and Vitest coverage proves schema migration, persistence, non-destructive retry behavior, query fields, member chart point filtering, dual-series rendering, synchronized comparison loading, day-range refresh, and cancellation. Final verification includes lint, production build, browser checks at desktop and mobile widths, deployment commit checks, service/timer state, public health, and served-bundle evidence.
