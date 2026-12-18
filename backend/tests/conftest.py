"""Every test runs against a throwaway data folder.

Set before any app module is imported (config reads VME_DATA_DIR once,
at import), so no test can read or write the real media tree, clubs or
site.json.
"""

import os
import tempfile

os.environ["VME_DATA_DIR"] = tempfile.mkdtemp(prefix="vme-test-")
