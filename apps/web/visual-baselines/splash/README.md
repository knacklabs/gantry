# Splash baseline review

These PNGs are the proposed contract baselines for the splash. The owner reviews
these against `docs/reference/onboarding/gantry-onboarding-v2.dc.html` in the
screen pull request; generation alone does not record that approval.

The committed visual contract moves required employee name and job title to the
splash. It keeps the centred lockup, woven grid, rolling role text and pill CTA;
light mode uses the existing light surface tokens. No external fonts or assets
are requested. Identity fields use the existing TextField composition.

The browser test covers every contract viewport in light and dark with ordinary,
system-reduced and saved-reduced motion. Desktop and phone additionally capture
name focus, inline errors, reveal at 150 ms, role roll at 4000 ms, and CTA hover
and press. Test: `onboarding-step-one.postgres.e2e.test.ts`, case `matches the
splash and model contract in every viewport, theme and motion preference` and
case `captures keyboard focus, inline errors, provider selection and validated
model states`.

Captured with the repository-pinned Playwright Chromium, scale 1, en-GB, UTC,
local packaged fonts, blocked external network and frozen animation frames.

Pixel comparisons use Ubuntu 24.04 (x86-64), the nightly runner's platform.
The employee setup flow still runs on other platforms with Postgres and
Playwright installed.

The test browser disables partial rasterization so earlier focus and scroll
damage cannot change rounded-edge pixels. Splash pointer states start after a
fresh reload, independently of the input-focus capture. Exact PNG comparison
remains required.
