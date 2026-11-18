import os
import tempfile
import unittest
from unittest import mock

from app.main import load_env_file


class LoadEnvFileTest(unittest.TestCase):
    def _write(self, text):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        path = os.path.join(d.name, ".env")
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)
        return path

    def test_fills_missing_values(self):
        path = self._write('ALLOWED_ORIGINS=chrome-extension://abc\nLLM_MODEL="openai/gpt-oss-120b"\n')
        with mock.patch.dict(os.environ, {}, clear=True):
            self.assertEqual(load_env_file(path), path)
            self.assertEqual(os.environ["ALLOWED_ORIGINS"], "chrome-extension://abc")
            self.assertEqual(os.environ["LLM_MODEL"], "openai/gpt-oss-120b")

    def test_existing_environment_wins(self):
        path = self._write("LLM_MODEL=from-file\n")
        with mock.patch.dict(os.environ, {"LLM_MODEL": "from-env"}, clear=True):
            load_env_file(path)
            self.assertEqual(os.environ["LLM_MODEL"], "from-env")

    def test_no_file_is_not_an_error(self):
        with mock.patch.dict(os.environ, {}, clear=True):
            with mock.patch("app.main.find_dotenv", return_value=""):
                self.assertIsNone(load_env_file())


if __name__ == "__main__":
    unittest.main()
