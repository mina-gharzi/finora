import os

from tests.helpers import TEST_SECRET

# app.main builds its module-level FastAPI app on import; tests need a valid
# throwaway secret before any test module or conftest imports it.
os.environ["ANALYTICS_SERVICE_SECRET"] = TEST_SECRET
