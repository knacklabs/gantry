# Model setup baseline review

These PNGs are proposed contract baselines, awaiting owner comparison with the
review-only V2 HTML. Generation does not record approval.

The existing onboarding shell owns the fixed rail and global navigation. The
model card keeps its summary, heading band and bottom action outside the inner
scroller. Provider, authentication, harness, credential, validation and model
controls use the existing primitives and API catalog. Required duties live in
the same scroller because the splash owns the name and job title.

`onboarding-step-one.postgres.e2e.test.ts` covers all six viewports, both themes,
and ordinary, system-reduced and saved-reduced motion. The additional desktop
and phone cases show a real failed Bedrock configuration and a validated
Anthropic configuration with a selected model. Credentials are blank after each
check. Contrast and keyboard focus are checked through the rendered screen.

The focused browser case captures only the provider group (including its keyboard
outline) at desktop and phone widths in both themes. Its desktop-only
validation-failed-in-view crops show the complete recovery alert after scrolling
it fully into view, with viewport intersection and text contrast assertions.
The existing full-page cases and all their PNGs remain unchanged. These six
focused captures await the owner's visual acceptance.

The baselines use the repository-pinned Playwright Chromium, scale 1, en-GB,
UTC and local packaged fonts with external network blocked. Desktop captures
show the internal scroll position after selecting a model; phone captures use
normal document scrolling as required by the contract.

Pixel comparisons use Ubuntu 24.04 (x86-64), the nightly runner's platform.
The employee setup flow still runs on other platforms with Postgres and
Playwright installed.

The test browser disables partial rasterization so earlier focus and scroll
damage cannot change rounded-edge pixels. Splash pointer states start after a
fresh reload, independently of the input-focus capture. Exact PNG comparison
remains required.
