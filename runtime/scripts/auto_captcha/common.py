"""Public, secret-free failure contract for the optional automatic slider adapter."""
from __future__ import annotations

REASONS = frozenset({
    'cancelled', 'dependency_missing', 'model_low_confidence', 'model_invalid',
    'challenge_changed', 'unsupported_layout', 'sdk_rejected', 'sdk_frequency',
    'timeout', 'browser_error', 'gate_blocked', 'invalid_proof',
    'identity_mismatch', 'captcha_repeated', 'risk_control',
    'network_profile_unsupported', 'invalid_configuration',
})
SIGNAL_SOURCES = frozenset({'page_text', 'frame_text', 'sdk_callback'})


class CaptchaFailure(RuntimeError):
    """Accept fixed reason codes only; never copy an SDK/HTTP exception payload."""

    def __init__(self, reason: str, *, signal_source: str | None = None,
                 verify_code: int | None = None):
        if reason not in REASONS:
            reason = 'invalid_configuration'
        self.reason = reason
        self.signal_source = (signal_source
                              if reason == 'sdk_frequency' and type(signal_source) is str
                              and signal_source in SIGNAL_SOURCES else None)
        self.verify_code = (verify_code
                            if reason == 'sdk_rejected' and type(verify_code) is int
                            and 1 <= verify_code <= 999999 else None)
        self.response_class = ('anti_abuse' if reason in {'risk_control', 'sdk_frequency'}
                               else 'gate_blocked' if reason == 'gate_blocked'
                               else 'captcha_challenge')
        super().__init__('auto_captcha:' + reason)
