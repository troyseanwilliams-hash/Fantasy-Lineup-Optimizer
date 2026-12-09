# EliteLineup AI

## Overview

EliteLineup AI is a web application for Daily Fantasy Sports (DFS) players on DraftKings. It provides lineup optimization tools plus a Prop Bets page of real DraftKings Sportsbook player-prop lines, across NBA, NFL, NHL and GOLF (SOCCER coming soon, MLB off-season). The platform utilizes Linear Programming based on player projections to generate optimal lineups, aiming to enhance users' DFS strategies and improve success rates through data-driven insights.

### Draft Hub (July 2026 expansion)
- **Mock Draft Simulator**: practice drafts vs AI opponents (ADP softmax + roster needs + position runs + late-round K/DST), any slot/size/scoring, graded results with projected league standings. Gated like Live Draft.
- **Custom league re-rank**: Superflex (QB ×1.3) and TE Premium (TE ×1.12) toggles switch Rankings to a value-ordered flat list.
- **Cheat sheet export**: print-optimized sheet + CSV download honoring format/modifiers (Star+).
- **Rank movement**: daily board snapshots in `draft_rank_snapshots` (written on rankings refresh); `GET /api/nfl/draft-rankings/history`; Risers/Fallers strip with news headlines on the Rankings tab.

### Admin funnel (July 2026)
- `signup_events` table records signup attempts/errors/duplicates, login errors, checkout started/completed (see `server/funnel.ts`).
- `GET /api/admin/funnel?days=` + "User Funnel" panel in Admin: failed signups, signed-up-but-unpaid users, abandoned checkouts, raw event feed.

### Season state (Dec 2026)
- ACTIVE: NBA, NFL, NHL, GOLF. COMING_SOON: SOCCER (in season, waiting on a real projection source). OFF_SEASON: MLB. Draft Hub hidden (`FEATURE_VISIBILITY.draftHub = false`).
- DraftKings only for customers (`FANDUEL_ENABLED = false`, Yahoo removed).

### Prop Bets (Dec 2026)
- `/props` shows only real DraftKings Sportsbook player-prop lines from The Odds API (`server/odds-api.ts`, `generateDailyProps` in `server/routes.ts`). Requires `ODDS_API_KEY`; with no key or no posted lines nothing is written and the page shows an empty state. No synthetic/fallback lines.
- Supported sports: `PROPS_SUPPORTED_SPORTS` (NBA, NFL, NHL, MLB) intersected with `ACTIVE_SPORTS` → `PROPS_ACTIVE_SPORTS` (GOLF has no props feed and is hidden on the page).
- Source: SharpAPI free plan (DraftKings + FanDuel, `server/sharpapi.ts`) when `SHARPAPI_KEY` is set, else The Odds API.
- Value math (`rankPropPicks` in `server/odds-api.ts`): `props.edge` is the expected value (%) of the pick at the best price, priced against the OTHER books' no-vig consensus (leave-one-out); a single-book line is priced against its own no-vig line, so its edge is negative.
- Top Picks and plans (`shared/prop-picks.ts`): a Top Pick has edge >= 3% with 2 books or >= 2% with 3+. Guest: 1 Free Pick per sport; Free: 2 lines (first is the Free Pick); Sharpshooter: every Top Pick plus up to 10 lines per sport; Champion: everything. `/api/props` returns `isTopPick`, `isFreePick`, `lockedCount`, `lockedTopPicks`.
- `props.confidence` stores the no-vig market probability (%) of `props.pick`, the side with the higher no-vig probability ("market lean"). It is not a model prediction. Player team is resolved from the DK player pool by normalized name; unresolved players have `team = ""` and the page shows the matchup.
- NFL prop lines also feed the market projection blend (`server/market-projections.ts`).
- Removed Dec 2026: the pick'em entry builder and board (no real integration; its legacy entries table stays in `shared/schema.ts` so data isn't dropped), Parlay Builder (synthesized odds), NFL MME preview (mock data), `/api/golf-analysis` (seeded-random weather/course fit). `/nfl-draft` redirects to `/` while `FEATURE_VISIBILITY.draftHub` is false.

### Email (Resend, Dec 2026)
- `server/email.ts` sends through Resend's REST API from `EliteLineup AI <noreply@elitelineup.com>`. No npm package needed.
- Secrets: `RESEND_API_KEY` (required to send), optional `EMAIL_FROM`, `EMAIL_REPLY_TO`, `APP_URL` (defaults to https://elitelineup.com). Without the key, emails are logged and skipped.
- Sends: password reset (`server/password-reset.ts`, `/forgot-password` and `/reset-password` pages, 1-hour single-use hashed tokens in `password_reset_tokens`, created at startup), welcome email on signup, purchase confirmation from the Stripe webhook, and injury alert emails (Out/Doubtful, before lock, Sharpshooter+ users with email + injury alerts on; logged in `alert_deliveries`).
- All Stripe success/cancel/portal URLs use `APP_URL`, never the request host.

### Admin bootstrap
- No credentials in code. To create the first admin, set `ADMIN_SEED_EMAIL` and `ADMIN_SEED_PASSWORD` in Secrets, restart once, then delete them. An existing account is only promoted to admin; its password is never overwritten.

### DraftKings classic optimizer rules (solveLineup)
- Min 2 games is enforced in the LP. DK NHL requires players from 3+ teams (`DK_NHL_MIN_TEAMS`).
- If the LP picks players that can't fill every DK slot (dual-position double counting in NBA, NHL, soccer), that set is cut and the LP re-solves (up to `MAX_SLOT_REPAIR_ATTEMPTS`).
- Golf slates without published DK salaries are skipped. Salaries are never estimated.
- Tests: `npx tsx --test tests/dk-classic-sports.test.ts`.

### Projections data (Dec 2026)
- **Hook**: `applyProjectionSignals()` (`server/projection-signals.ts`) runs once in every projection chain in `routes.ts`, right after `applyMarketProjectionBlend()`. It applies player-prop projections (NBA/NHL, NFL fallback) and then NFL weather.
- **Player props** (`server/odds-props-feed.ts`, `server/prop-projections.ts`): The Odds API event odds for NBA/NHL/NFL games starting in the next 36h (DraftKings first, then FanDuel), kept in memory. Lines are converted to expected DK points and blended: `final = (1−w)·model + w·prop`. A prop projection outside 0.5–1.8× the model is ignored. NFL players already blended by `market-projections.ts` are skipped. A cron runs every 15 min: each sport refreshes hourly, plus one forced refresh 30–60 min before the earliest DK main slate locks.
  - Env: `ODDS_API_KEY` (no key = no-op), `PROP_BLEND_WEIGHT` (default 0.5), `ODDS_PROPS_MAX_EVENTS_PER_RUN` (10), `ODDS_PROPS_REFRESH_MIN` (60), `ODDS_PROPS_MIN_REMAINING` (1000; leaves credits for the Prop Bets page; the feed stops when `x-requests-remaining` drops below this and probes again hourly or next month), `ODDS_PROPS_PACING=0` turns off the even daily spread of credits, `PROP_PROJECTIONS_DISABLED=1` turns it off.
  - Cost: each event call costs about one credit per market (NBA 7, NHL 6, NFL 6). Events more than 12h away are re-pulled at most every 6h. The `/events` listing is free. Status: `GET /api/props/feed-status`.
- **NFL weather** (`server/weather.ts`): National Weather Service hourly forecast for the home stadium, averaged over kickoff to kickoff+3h. Domes and retractable roofs (unknown roof state), including SoFi, get 1.0. Wind buckets (10–15 / 16–25 / 25+ mph) follow Covers' study of 2,720 outdoor games. Rain or snow applies at ≥60% precipitation chance. The result is clamped to 0.75–1.10. Players whose projection already has a market blend, and the sim paths (which scale by Vegas implied totals), get half the effect. Forecasts are cached 60 min; the forecast URL for each stadium is cached 7 days. Requests stop waiting after `NFL_WEATHER_TIMEOUT_MS` (default 2500) and run without the adjustment. `NFL_WEATHER_DISABLED=1` turns it off. Public endpoint: `GET /api/weather/nfl?slateId=`. International games use the home team's stadium (known gap).
- **Backtest**: `npm run backtest -- --sport NBA --days 30 [--cash-line 280] [--gpp-win 360] [--contests contests.csv] [--exclude-zero]`. It is read-only. It reports MAE/RMSE/r/bias/calibration slope for DK FPPG, the stored projection, and the history snapshot, by salary tier and position. It also scores cash and GPP `solveLineup` lineups against actual points and against the hindsight-optimal lineup. Output goes to stdout and `./backtest-<sport>-<date>.csv`. The contests CSV columns are `date,sport,cash_line,winning_score`.
- Tests: `npx tsx --test tests/prop-projections.test.ts tests/weather.test.ts`.

## User Preferences

Preferred communication style: Simple, everyday language.

## System Architecture

### Frontend
- **Framework**: React 18 with TypeScript and Wouter for routing.
- **State Management**: TanStack React Query for server state; local React for UI state.
- **UI**: shadcn/ui (New York style) built on Radix UI, styled with Tailwind CSS (dark theme, platform-specific colors).

### Backend
- **Runtime**: Node.js with Express and TypeScript.
- **API**: RESTful JSON API with Zod validation.
- **Optimization**: Linear Programming via `javascript-lp-solver`.
- **Authentication**: Session-based with bcryptjs.
- **Data Refresh**: Hourly cron jobs for projections, props, and player status, with accelerated refresh before contests.
- **Injury Handling**: Live injury statuses from DraftKings API, adjusting player projections or exclusions. Yahoo-specific statuses are normalized.
- **Confirmed Starter Boost**: 5% projection boost for DraftKings confirmed starters.
- **Data Source**: DraftKings public API is the primary system of record for player and slate data. All DK slates (main + alternates) are loaded daily for each active sport with full player pools and boost scoring. FanDuel and Yahoo load main slates only.
- **Active Sports (Season-Aware)**: Sports nav is driven by three lists in `shared/platform-config.ts`. `ACTIVE_SPORTS` are in-season and fully available. `COMING_SOON_SPORTS` are shown in nav with the badge from `COMING_SOON_LABELS`. `OFF_SEASON_SPORTS` are hidden from nav; MLB is also blocked server-side by the `/api` middleware. Backend ingest loads DK data for all six sports regardless. See "Season state" above for the current lists.
- **Soccer is Coming Soon**: shown in nav but not selectable. World Cup-specific promotions, feeds, and builders are disabled (`WORLD_CUP_ENABLED = false`).
- **Timezone Handling**: DraftKings times are processed as Eastern Time, stored as UTC.
- **Golf News Hub**: Combines ESPN news with PGA Tour scoreboard data.
- **Boost Engine**: Data-driven scoring using player history, trends, salary movement, floor/ceiling projections, momentum, team environment, and sport-specific stacking. Boost multiplier: `boostScore * 0.008` capped at ±8%. Boosts are computed for all DK slates (main + alternates) and main slates on other platforms. Includes actual-performance anchor: when a player's recency-weighted actual average (0.85 decay, last 10 games) significantly trails their projection, positive boosts are dampened (<70% of proj → 30% of boost, <85% → 55%, <95% → 75%). Requires ≥3 actual data points to activate.
- **Historical Adjustments**: Auto-learning module applies winning lineup patterns and salary/position accuracy multipliers.
- **Lineup Preservation**: Saved lineups move to "review" status during slate refreshes. Player overrides (exclusions, locks, boosts) survive slate refreshes via DraftKings player ID migration.
- **Non-Main Slate Repopulation**: After main seed, non-main DK slates with 0 players (kept because of associated lineups) are automatically repopulated via `fetchDKSlateByDraftGroup`, with a 3-hour expiry guard and metadata refresh.
- **Sim Pool Parity**: Both Pro Optimizer Sim and Vault ReSim use the full player pool (no artificial trimming) with identical projection pipelines (boosts, ceiling, leverage, historical, DvP, Vegas). Sim Regenerate LP solves use 70/30 blended sim/base projections to anchor candidates near optimizer quality, with an auto-calculated projection floor (85% of baseline optimal) filtering weak candidates.
- **Min/Max Player Exposure**: Per-player and global min/max exposure controls across Pro Optimizer, Sim Optimizer, Sim Regenerate, and Bulk Regenerate. Min exposure guarantees a player appears in at least X% of lineups; max exposure caps appearances. Global min applies only to players already appearing in selections. Validated frontend-side (min ≤ max). Exposure tracking panel shows both min/max limit violations.
- **Player Swap**: One-click player swaps within generated lineups.
- **DK Entries Import**: CSV import for DraftKings entries (Champion tier).
- **Slate Override**: Vault Regenerate and ReSim support overriding the player pool slate, with a frontend slate selector dropdown and backend sport/platform compatibility validation.
- **Bulk Regenerate**: Regenerates multiple selected lineups using advanced optimization.
- **Saved Lineup Sim Scoring**: Run Monte Carlo simulations on saved lineups to calculate P75/P90/median/composite scores. Sim data is cleared automatically when lineups are modified.
- **Sim Regenerate**: Regenerate saved lineups using full Monte Carlo sim optimization, selecting the best candidates sorted by a user-chosen metric (P90, P75, Composite, Median, or Average). Optimized scoring with candidate limiting and typed arrays to stay within production HTTP timeouts. Adaptive sim count: calibrates LP solve time from first 10 solves, then caps remaining sims to fit within a 20-second LP budget. Player pool trimmed to top 20 per position (50 for Golf) plus 5 cheapest per position for LP solving (min-exposure players always kept in pool), with full-pool fallback if trimming causes infeasibility. Min-exposure players are force-locked into a proportional percentage of sim solves to guarantee candidate lineups containing them.
- **Monte Carlo Simulation Engine**: Game-script simulation for GPP lineup optimization, featuring a three-level variance model and sport-specific correlations (NFL QB cascade, MLB/NHL correlations). Includes Vegas context for variance scaling and DvP adjustments.
- **Vegas Client**: Fetches game totals and implied team totals from The Odds API with ESPN scoreboard fallback.
- **DvP Client**: Defense vs Position engine using ESPN public team stats API for projection multipliers.
- **Manual Stack Game Selector**: Allows users to select a specific game in Sim Mode for a 15% projection boost to players in that game.
- **Actual Points Backfill**: Standalone ESPN-based actual fantasy points backfill for player history (7-day rolling window, including today). Runs on startup and daily at 3:15 AM ET, independent of winning lineup analysis. Supports NBA, NHL, MLB, NFL. Includes retry logic for ESPN API calls.
- **Actual Points Gap-Fill**: Cron job at 9 AM, 3 PM, and 9 PM ET scans the last 14 days for sport/date combinations with less than 95% coverage and re-fetches ESPN data to fill gaps. Only NULL actual_points are treated as missing (resolved zero-point games are preserved).
- **Winning Lineup Agent**: Automated nightly analysis to construct "perfect hindsight" optimal lineups using actual ESPN box score data for supported sports.
- **Inactive Player Filter**: Automatically excludes inactive or low-productivity players.
- **Player Configuration**: Per-user, per-slate overrides for custom projections, boosts, locks, exclusions, and per-player min/max exposure limits. Exposure overrides persist and apply automatically across all optimizers (Pro, Sim, Bulk Regenerate, Sim Regenerate). Includes platform selector (DraftKings/FanDuel/Yahoo) defaulting to DraftKings. Uses `includeStarted=true` to show all active slates regardless of grace period. Slate selector dropdown filters displayed players by specific slate (shown when multiple slates exist for the platform), while all overrides save universally to the main slate via DraftKings player ID cross-reference.
- **Lineup Grading**: Client-side engine assigns grades based on projected score, efficiency, construction, ceiling, and player health.
- **Live Score Tracker**: Real-time tracking of lineup performance with per-player scoring breakdowns using ESPN box scores.
- **Notification Preferences**: Email on/off and injury alerts (SMS, scoring-milestone and pre-game toggles removed; nothing sent them).
- **Performance Dashboard**: Displays aggregate performance stats, "Today's Activity," and historical data.
- **GatedContent Component**: Manages feature access based on subscription tier.
- **Showdown Builder**: Single-game DFS lineup optimization (CPT/FLEX or MVP/FLEX formats) with a dedicated Showdown Sim Mode.
- **FanDuel Ingest**: Fetches FD slates/players from multiple sources, including a DraftKings cross-platform fallback for scaling salaries and mapping positions when no FD API keys are set.
- **Yahoo Ingest**: Fetches Yahoo DFS slates/players from RotoWire API and Yahoo DFS Lobby API, with CSV upload support. Handles Yahoo-specific API patterns and salary cap.
- **Ingest Routes**: Admin-only API for triggering FD/Yahoo data ingestion, with daily cron scheduling.
- **Starting Lineups**: Integrates NBA starting lineup data from an external API, updating player projections and injury statuses.
- **AI Scout**: Rule-based signal engine using ESPN public APIs to detect player status (OUT, questionable), news (hot streak), and value spikes. Signals are automatically applied during optimization.
- **Slate Lifecycle**: Slates are marked inactive 3 hours after start time and filtered from user-facing endpoints.

### Platform Configuration
- Shared configuration for sport-specific roster slots, salary caps, and position constraints.
- Multi-platform support for DraftKings, FanDuel, and Yahoo, including specific salary caps and CSV export formats.
- Platform-specific colors and salary formatting.

### Data Storage
- **Database**: PostgreSQL with Drizzle ORM.
- **Key Tables**: Users, slates, players, lineups, subscriptions, player history, player overrides, lineup scores.

### Ownership Projection Engine
- Modular, multi-sport engine using softmax-based probability distribution with configurable weights for projection, salary, value, recency, and position chalk multipliers.
- Supports `gpp_large`, `gpp_small`, and `cash` contest types.

### Ownership Heatmap
- Displays top-owned players by position for selected sport/slate and contest type.

### Subscription System
- **Tiers**: Basic (free), Star, and Pro, with 7-day free trials.
- **Payment**: Stripe Elements for upgrades and customer portal.

### SEO
- **Meta Tags**: Title, description, Open Graph, Twitter Card tags in `client/index.html` with per-page overrides via `usePageMeta` hook (`client/src/hooks/use-page-meta.ts`).
- **Structured Data**: JSON-LD `WebApplication` schema with pricing tiers and feature list.
- **Sitemap**: Dynamic XML sitemap at `/sitemap.xml` served from `server/routes.ts`.
- **Robots.txt**: Served from `server/routes.ts`, blocks `/admin`, `/optimizer/`, `/optimizer-pro/`, `/api/`.
- **Canonical URLs**: Set per-page via the `usePageMeta` hook.
- **Pages with SEO**: Home, Pricing, About, Terms, Privacy, Login, Lineup Builder, Prop Insights, Sim Guide.

## External Dependencies

- **PostgreSQL Database**: Main data storage.
- **Stripe**: Payment gateway.
- **DraftKings Public API**: DFS data source.
- **ESPN Public API**: Live sports news and scores.
- **The Odds API**: Game totals and implied team totals, and DraftKings Sportsbook player-prop lines (the only source for Prop Bets; needs `ODDS_API_KEY`).
- **lineups.com Public API**: NBA starting lineup data.
- **NPM Packages**: `drizzle-orm`, `javascript-lp-solver`, `express`, `bcryptjs`, `stripe`, `@tanstack/react-query`, `zod`, `wouter`, `shadcn/ui`.