/**
 * Floating support chat widget (bottom-right). A round chat button opens a
 * contact form that emails support via FormSubmit.co through a hidden iframe
 * (no CORS, no backend). Ported from the NV-Order-Validator app, adapted to
 * this app's Polaris-React + .bpts-* CSS stack.
 */

import { useState } from "react";

const SUPPORT_EMAIL = "support@nvtrends.com";
const HELP_DOCS_URL = "https://www.nvtrends.com/docs/bulk-price-tag-scheduler";

function isValidEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

export function SupportWidget() {
  const [open, setOpen] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState("");

  const reset = () => {
    setSubmitted(false);
    setEmailError("");
  };

  return (
    <>
      {/* Native form posts here so there's no CORS / page navigation. */}
      <iframe title="Support form submit target" name="support-submit-frame" style={{ display: "none" }} />

      <div className="bpts-support">
        {open && (
          <div className="bpts-support__panel" role="dialog" aria-label="Contact support">
            <div className="bpts-support__head">
              <div>
                <div className="bpts-support__eyebrow">Support</div>
                <div className="bpts-support__title">Contact us</div>
              </div>
              <button
                type="button"
                className="bpts-support__close"
                aria-label="Close support form"
                onClick={() => {
                  setOpen(false);
                  reset();
                }}
              >
                ×
              </button>
            </div>

            <p className="bpts-support__hint">
              Need a quick answer first?{" "}
              <a href={HELP_DOCS_URL} target="_blank" rel="noopener noreferrer">
                View help &amp; documentation
              </a>
            </p>

            {submitted ? (
              <div className="bpts-support__sent">
                <strong>Message sent.</strong>
                <span>We received your request and will get back to you.</span>
              </div>
            ) : (
              <form
                action={`https://formsubmit.co/${SUPPORT_EMAIL}`}
                method="post"
                target="support-submit-frame"
                onSubmit={(event) => {
                  if (!isValidEmail(email)) {
                    event.preventDefault();
                    setEmailError("Enter a valid email address.");
                    return;
                  }
                  setEmailError("");
                  setSubmitted(true);
                }}
              >
                <input type="hidden" name="_captcha" value="false" />
                <input
                  type="hidden"
                  name="_subject"
                  value="NV Bulk Price Editor support request"
                />

                <label className="bpts-support__label">
                  Name
                  <input className="bpts-support__input" name="name" required />
                </label>

                <label className="bpts-support__label">
                  Email
                  <input
                    className="bpts-support__input"
                    type="email"
                    name="email"
                    required
                    value={email}
                    onChange={(event) => {
                      const next = event.currentTarget.value;
                      setEmail(next);
                      if (emailError) setEmailError(isValidEmail(next) ? "" : "Enter a valid email address.");
                    }}
                  />
                </label>
                {emailError ? <div className="bpts-support__err">{emailError}</div> : null}

                <label className="bpts-support__label">
                  Message
                  <textarea className="bpts-support__input" name="message" rows={4} required />
                </label>

                <div className="bpts-support__actions">
                  <button
                    type="button"
                    className="bpts-support__btn bpts-support__btn--secondary"
                    onClick={() => {
                      setOpen(false);
                      setEmailError("");
                    }}
                  >
                    Cancel
                  </button>
                  <button type="submit" className="bpts-support__btn bpts-support__btn--primary">
                    Send message
                  </button>
                </div>
              </form>
            )}
          </div>
        )}

        <button
          type="button"
          className="bpts-support__trigger"
          aria-label={open ? "Close support chat" : "Open support chat"}
          aria-expanded={open}
          onClick={() => {
            setOpen((value) => !value);
            reset();
          }}
        >
          {open ? (
            <svg width="22" height="22" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
              <path d="M5.7 4.3 4.3 5.7 8.6 10l-4.3 4.3 1.4 1.4L10 11.4l4.3 4.3 1.4-1.4L11.4 10l4.3-4.3-1.4-1.4L10 8.6 5.7 4.3z" />
            </svg>
          ) : (
            <svg width="22" height="22" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
              <path d="M10 2c4.418 0 8 2.798 8 6.25S14.418 14.5 10 14.5c-.87 0-1.708-.11-2.49-.314L3.7 15.8a.6.6 0 0 1-.8-.71l.86-2.86C2.66 11.2 2 9.79 2 8.25 2 4.798 5.582 2 10 2zm-2.75 5.1a1 1 0 1 0 0 2 1 1 0 0 0 0-2zm2.75 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2zm2.75 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2z" />
            </svg>
          )}
        </button>
      </div>
    </>
  );
}
