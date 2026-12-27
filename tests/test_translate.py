import json
import subprocess
import unittest
import urllib.error
from pathlib import Path
from unittest.mock import patch

from backend.translate import list_models, translate

_REQUEST = {
    "provider": "api",
    "model": "test-model",
    "baseUrl": "https://example.org/v1/",
    "apiKey": "example-test-value",
    "sourceLanguage": "中文",
    "targetLanguage": "English",
    "prompt": "Use 'agent' consistently.",
    "source": r"\section{方法} 用 $n$ 表示数量。\cite{paper}",
    "timeout": 45,
}
_TARGET = r"\section{Method} Let $n$ denote the count.\cite{paper}"


class TestModelSelection(unittest.TestCase):
    @patch("subprocess.run")
    def test_codex_only_lists_visible_models_in_provider_order(self, run):
        catalog = {"models": [
            {"slug": "first", "visibility": "list"},
            {"slug": "internal", "visibility": "hide"},
            {"slug": "last", "visibility": "list"},
            {"slug": "first", "visibility": "list"},
        ]}
        run.return_value = subprocess.CompletedProcess([], 0, json.dumps(catalog))
        ids = list_models({**_REQUEST, "provider": "codex", "codexPath": "/tools/codex"})
        self.assertEqual(ids, ["first", "last"])
        self.assertEqual(run.call_args.args[0], ["/tools/codex", "debug", "models"])
        self.assertNotIn("input", run.call_args.kwargs)

    @patch("subprocess.run")
    def test_unavailable_codex_list(self, run):
        run.return_value = subprocess.CompletedProcess([], 1)
        with self.assertRaisesRegex(ValueError, "Codex"):
            list_models({**_REQUEST, "provider": "codex", "codexPath": "codex"})

    @patch("urllib.request.urlopen")
    def test_api_models_use_only_get_and_the_matching_service_key(self, request):
        data = {"data": [{"id": "provider/model"}, {}, {"id": "m2"}, {"id": "m2"}]}
        request.return_value.__enter__.return_value.read.return_value = json.dumps(data)
        for base in ["https://example.org/v1/", "https://example.org/v1/chat/completions"]:
            with self.subTest(base=base):
                ids = list_models({**_REQUEST, "baseUrl": base})
                self.assertEqual(ids, ["provider/model", "m2"])
                sent = request.call_args.args[0]
                self.assertEqual(sent.get_method(), "GET")
                self.assertEqual(sent.full_url, "https://example.org/v1/models")
                self.assertIsNone(sent.data)
                self.assertEqual(sent.get_header("Authorization"), "Bearer example-test-value")
                self.assertNotIn("Authorization", sent.headers)

    @patch("urllib.request.urlopen")
    def test_empty_list_allows_manual_entry(self, request):
        request.return_value.__enter__.return_value.read.return_value = '{"data":[]}'
        self.assertEqual(list_models(_REQUEST), [])


class TestCompletions(unittest.TestCase):
    @patch("urllib.request.urlopen")
    def test_post_and_strip_fences(self, request):
        _response(request, f"```latex\n{_TARGET}\n```")
        self.assertEqual(translate(_REQUEST), _TARGET)
        http = request.call_args.args[0]
        self.assertEqual(http.get_method(), "POST")
        self.assertEqual(http.full_url, "https://example.org/v1/chat/completions")
        self.assertEqual(http.get_header("Authorization"), "Bearer example-test-value")
        self.assertEqual(request.call_args.kwargs["timeout"], 45)
        body = json.loads(http.data)
        self.assertEqual(body["model"], "test-model")
        self.assertIn(_REQUEST["prompt"], body["messages"][0]["content"])
        self.assertEqual(body["messages"][1]["content"], _REQUEST["source"])

    @patch("urllib.request.urlopen")
    def test_complete_url_without_key(self, request):
        _response(request, _TARGET)
        url = "http://127.0.0.1:1234/v1/chat/completions"
        translate({**_REQUEST, "baseUrl": url, "apiKey": ""})
        sent = request.call_args.args[0]
        self.assertEqual(sent.full_url, url)
        self.assertIsNone(sent.get_header("Authorization"))

    @patch("urllib.request.urlopen")
    def test_empty_input_skips_request(self, request):
        self.assertEqual(translate({**_REQUEST, "source": "   "}), "")
        request.assert_not_called()

    @patch("urllib.request.urlopen")
    def test_reject_truncated_result(self, request):
        _response(request, _TARGET, "length")
        with self.assertRaisesRegex(ValueError, "完整"):
            translate(_REQUEST)

    @patch("urllib.request.urlopen")
    def test_sanitize_http_failure(self, request):
        request.side_effect = urllib.error.HTTPError("url", 401, "secret-value", {}, None)
        with self.assertRaisesRegex(ValueError, "401") as ctx:
            translate(_REQUEST)
        self.assertNotIn("secret-value", str(ctx.exception))


class TestTeX(unittest.TestCase):
    @patch("urllib.request.urlopen")
    def test_reject_altered_commands_and_formulas(self, request):
        for fragment in [
            r"\begin{align*}x &= y\end{align*}", r"\[z^2\]", r"$z$",
            r"\label{fig:x}", r"\ref{method}", r"\citep[1]{key}",
            r"\input{chapters/b}", r"\section{方法}",
        ]:
            with self.subTest(fragment=fragment):
                _response(request, "Unrelated text")
                with self.assertRaisesRegex(ValueError, "TeX"):
                    translate({**_REQUEST, "source": fragment})

    @patch("urllib.request.urlopen")
    def test_reject_changed_citation_key(self, request):
        _response(request, _TARGET.replace("{paper}", "{other}"))
        with self.assertRaisesRegex(ValueError, "TeX"):
            translate(_REQUEST)


class TestCodex(unittest.TestCase):
    @patch("subprocess.run")
    def test_isolated_codex_stdin(self, run):
        def answer(args, **kwargs):
            self.assertIn("--ephemeral", args)
            self.assertEqual(args[args.index("--model") + 1], "test-model")
            self.assertEqual(args[args.index("--sandbox") + 1], "read-only")
            self.assertIn(_REQUEST["source"], kwargs["input"])
            self.assertNotIn(_REQUEST["apiKey"], str(args) + kwargs["input"])
            path = Path(args[args.index("--output-last-message") + 1])
            self.assertEqual(path.parent, Path(kwargs["cwd"]))
            path.write_text(_TARGET)
            return subprocess.CompletedProcess(args, 0)

        run.side_effect = answer
        actual = translate({**_REQUEST, "provider": "codex", "codexPath": "codex"})
        self.assertEqual(actual, _TARGET)


def _response(mock, content: str, finish: str = "stop") -> None:
    choice = {"message": {"content": content}, "finish_reason": finish}
    mock.return_value.__enter__.return_value.read.return_value = json.dumps(
        {"choices": [choice]}
    )
