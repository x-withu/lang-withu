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

    @patch("urllib.request.urlopen")
    def test_missing_catalog_allows_manual_entry(self, request):
        request.side_effect = urllib.error.HTTPError("url", 404, "missing", {}, None)
        self.assertEqual(list_models(_REQUEST), [])

    @patch("urllib.request.urlopen")
    def test_invalid_key_stops_setup_without_exposing_the_server_message(self, request):
        request.side_effect = urllib.error.HTTPError("url", 401, "private-value", {}, None)
        with self.assertRaisesRegex(ValueError, "401") as error:
            list_models(_REQUEST)
        self.assertNotIn("private-value", str(error.exception))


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


class TestResponses(unittest.TestCase):
    @patch("urllib.request.urlopen")
    def test_only_extract_final_assistant_text(self, request):
        payload = {
            "status": "completed",
            "output": [
                {"type": "reasoning", "summary": [{"text": "ignore"}]},
                {
                    "type": "message",
                    "role": "assistant",
                    "content": [
                        {"type": "output_text", "text": _TARGET[:10]},
                        {"type": "output_text", "text": _TARGET[10:]},
                    ],
                },
            ],
        }
        request.return_value.__enter__.return_value.read.return_value = json.dumps(payload)
        result = translate({
            **_REQUEST, "baseUrl": "https://example.org/v1/responses", "protocol": "responses"
        })
        self.assertEqual(result, _TARGET)
        sent = request.call_args.args[0]
        self.assertEqual(sent.full_url, "https://example.org/v1/responses")
        self.assertEqual(sent.get_header("Authorization"), "Bearer example-test-value")
        body = json.loads(sent.data)
        self.assertEqual(body["model"], "test-model")
        self.assertEqual(body["input"], _REQUEST["source"])
        self.assertIn(_REQUEST["prompt"], body["instructions"])
        self.assertFalse(body["store"])
        self.assertNotIn("messages", body)

    @patch("urllib.request.urlopen")
    def test_incomplete_response_is_rejected(self, request):
        request.return_value.__enter__.return_value.read.return_value = '{"status":"incomplete"}'
        with self.assertRaisesRegex(ValueError, "完整"):
            translate({**_REQUEST, "protocol": "responses"})

    @patch("urllib.request.urlopen")
    def test_refusal_cannot_replace_a_translation(self, request):
        payload = {
            "status": "completed",
            "output": [{"type": "message", "content": [{"type": "refusal"}]}],
        }
        request.return_value.__enter__.return_value.read.return_value = json.dumps(payload)
        with self.assertRaisesRegex(ValueError, "完整"):
            translate({**_REQUEST, "protocol": "responses"})


class TestMessages(unittest.TestCase):
    @patch("urllib.request.urlopen")
    def test_headers_system_prompt_and_text_blocks(self, request):
        payload = {
            "stop_reason": "end_turn",
            "content": [{"type": "thinking", "thinking": "ignore"}, {"type": "text", "text": _TARGET}],
        }
        request.return_value.__enter__.return_value.read.return_value = json.dumps(payload)
        for base in ("https://example.org", "https://example.org/v1", "https://example.org/v1/messages"):
            with self.subTest(base=base):
                result = translate({**_REQUEST, "baseUrl": base, "protocol": "messages"})
                self.assertEqual(result, _TARGET)
                sent = request.call_args.args[0]
                self.assertEqual(sent.full_url, "https://example.org/v1/messages")
                self.assertEqual(sent.get_header("X-api-key"), "example-test-value")
                self.assertEqual(sent.get_header("Anthropic-version"), "2023-06-01")
                self.assertIsNone(sent.get_header("Authorization"))
                self.assertNotIn("X-api-key", sent.headers)
                body = json.loads(sent.data)
                self.assertIn(_REQUEST["prompt"], body["system"])
                self.assertGreater(body["max_tokens"], 0)
                self.assertEqual(body["messages"], [{"role": "user", "content": _REQUEST["source"]}])

    @patch("urllib.request.urlopen")
    def test_reject_partial_output(self, request):
        payload = {"stop_reason": "max_tokens", "content": [{"type": "text", "text": _TARGET}]}
        request.return_value.__enter__.return_value.read.return_value = json.dumps(payload)
        with self.assertRaisesRegex(ValueError, "完整"):
            translate({**_REQUEST, "protocol": "messages"})


class TestDeepSeek(unittest.TestCase):
    @patch("urllib.request.urlopen")
    def test_all_protocols_share_one_model_catalog(self, request):
        request.return_value.__enter__.return_value.read.return_value = '{"data":[{"id":"deepseek-flash"}]}'
        for protocol in ("chat", "responses", "messages"):
            with self.subTest(protocol=protocol):
                params = {**_REQUEST, "protocol": protocol, "baseUrl": "https://api.deepseek.com"}
                self.assertEqual(list_models(params), ["deepseek-flash"])
                sent = request.call_args.args[0]
                self.assertEqual(sent.full_url, "https://api.deepseek.com/models")
                self.assertEqual(sent.get_header("Authorization"), "Bearer example-test-value")

    @patch("urllib.request.urlopen")
    def test_routes_without_silent_fallback(self, request):
        routes = {
            "chat": "/chat/completions",
            "responses": "/responses",
            "messages": "/anthropic/v1/messages",
        }
        request.side_effect = urllib.error.HTTPError("url", 401, "error", {}, None)
        for path in ("", "/v1", "/anthropic", "/anthropic/v1/messages"):
            for protocol, route in routes.items():
                with self.subTest(base=path, protocol=protocol):
                    request.reset_mock()
                    params = {**_REQUEST, "protocol": protocol, "baseUrl": "https://api.deepseek.com" + path}
                    with self.assertRaisesRegex(ValueError, "401"):
                        translate(params)
                    request.assert_called_once()
                    self.assertEqual(request.call_args.args[0].full_url, "https://api.deepseek.com" + route)

    @patch("urllib.request.urlopen")
    def test_unknown_protocol_fails_before_contacting_the_service(self, request):
        with self.assertRaisesRegex(ValueError, "未知"):
            translate({**_REQUEST, "protocol": "unknown"})
        request.assert_not_called()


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


class TestReasoningEffort(unittest.TestCase):
    @patch("urllib.request.urlopen")
    def test_protocol_parameters(self, request):
        request.side_effect = urllib.error.HTTPError("url", 400, "error", {}, None)
        for protocol, effort, expected in [
            ("chat", "high", {"reasoning_effort": "high"}),
            ("responses", "max", {"reasoning": {"effort": "max"}}),
            ("messages", "low", {"output_config": {"effort": "low"}}),
            ("chat", "none", {"thinking": {"type": "disabled"}}),
            ("messages", "none", {"thinking": {"type": "disabled"}}),
            ("responses", "none", {"reasoning": {"effort": "none"}}),
            ("chat", "default", {}),
        ]:
            with self.subTest(protocol=protocol, effort=effort):
                with self.assertRaisesRegex(ValueError, "400"):
                    translate({
                        **_REQUEST, "protocol": protocol, "effort": effort,
                        "baseUrl": "https://api.deepseek.com",
                    })
                body = json.loads(request.call_args.args[0].data)
                fields = {"reasoning_effort", "reasoning", "output_config", "thinking"}
                self.assertEqual({k: body[k] for k in fields & body.keys()}, expected)

    @patch("urllib.request.urlopen")
    def test_chat_none(self, request):
        _response(request, _TARGET)
        translate({**_REQUEST, "effort": "none"})
        self.assertEqual(json.loads(request.call_args.args[0].data)["reasoning_effort"], "none")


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
        params = {**_REQUEST, "provider": "codex", "codexPath": "codex"}
        for settings, level in [({}, "low"), ({"effort": "high"}, "high"), ({"effort": "default"}, None)]:
            with self.subTest(settings=settings):
                self.assertEqual(translate({**params, **settings}), _TARGET)
                args = run.call_args.args[0]
                if level:
                    self.assertEqual(args[args.index("--effort") + 1], level)
                else:
                    self.assertNotIn("--effort", args)


def _response(mock, content: str, finish: str = "stop") -> None:
    choice = {"message": {"content": content}, "finish_reason": finish}
    mock.return_value.__enter__.return_value.read.return_value = json.dumps(
        {"choices": [choice]}
    )
