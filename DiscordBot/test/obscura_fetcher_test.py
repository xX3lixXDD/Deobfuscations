import pathlib
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "src" / "obscura-fetcher"))
import fetch


class ObscuraFetcherTests(unittest.TestCase):
    def test_script_ids_normalize_to_obscura_api_loader(self):
        with patch.object(fetch.socket, "getaddrinfo", return_value=[(None, None, None, None, ("1.1.1.1", 443))]):
            self.assertEqual(fetch.loader_url("123456789"), "https://api.obscuravm.com/scripts/123456789")

    def test_non_obscura_url_and_non_https_are_refused(self):
        for value in ("https://example.org/payload", "http://api.obscuravm.com/scripts/123"):
            with self.subTest(value=value), self.assertRaises(fetch.FetchError):
                fetch.loader_url(value)

    def test_private_dns_resolution_is_refused(self):
        with patch.object(fetch.socket, "getaddrinfo", return_value=[(None, None, None, None, ("127.0.0.1", 443))]):
            with self.assertRaisesRegex(fetch.FetchError, "non-public"):
                fetch.validate_remote_url("https://api.obscuravm.com/scripts/123")

    def test_loader_id_does_not_enable_any_non_obscura_redirect(self):
        redirect = fetch.ObscuraRedirectHandler()
        with patch.object(fetch.socket, "getaddrinfo", return_value=[(None, None, None, None, ("1.1.1.1", 443))]):
            with self.assertRaises(fetch.FetchError):
                redirect.redirect_request(None, None, 302, "Found", {}, "https://attacker.invalid/")

    def test_bundled_runtime_profile_contains_no_personal_identity(self):
        config = fetch.load_runtime_config(pathlib.Path(fetch.__file__).with_name("runtime_config.json"))
        self.assertEqual(config["profile"], {"uid": "0", "place_id": "0", "player": "", "executor": "", "hwid": ""})


if __name__ == "__main__":
    unittest.main()
