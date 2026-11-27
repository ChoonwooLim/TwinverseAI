"""Short-lived credential for the scoped Mintac viewer, never a general access token."""
import hmac

from services.auth_service import SECRET_KEY

COOKIE_NAME = "tv_mintac_view"
COOKIE_PATH = "/api/presets/mintac/view/"
COOKIE_TTL = 180
COOKIE_KEY = hmac.digest(SECRET_KEY.encode(), b"twinverse:mintac-view:v1", "sha256")
COOKIE_AUDIENCE = "twinverse-mintac-view"
