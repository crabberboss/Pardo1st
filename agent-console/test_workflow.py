import unittest
import tempfile
from pathlib import Path
from unittest.mock import patch

import server


class WorkflowTests(unittest.TestCase):
    def test_external_prompt_reloads_without_restart(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "agent-system-prompt.txt"
            with patch.object(server, "SYSTEM_PROMPT_FILE", path), \
                 patch("server.pardo_connection.control", return_value={"revision": 1}), \
                 patch("server.pardo", return_value={"content": '{"tool":"chat","reply":"完成"}'}) as pardo:
                server.route("你好", [], "workspace")
                self.assertEqual(path.read_text(encoding="utf-8").strip(), server.SYSTEM)
                path.write_text("自定义规则：回复简洁", encoding="utf-8")
                server.route("你好", [], "workspace")
                self.assertIn("自定义规则：回复简洁", pardo.call_args.args[1]["messages"][0]["content"])

    def test_previous_answer_resolves_this_chapter(self):
        history = [{"role": "user", "content": "找肉食任务"},
                   {"role": "assistant", "content": "出现在第四十四章《农奴与自由民》，下一章是第四十五章。"}]
        self.assertEqual(server.requested_reader_chapter("好，阅读模式打开这一章", history), 44)
        self.assertEqual(server.chapter_number("一千六百零三"), 1603)

    def test_history_keeps_context_and_discards_failed_tool_text(self):
        history = [{"role": "user", "content": f"问题 {i}"} for i in range(14)]
        history[-2] = {"role": "assistant", "content": "HTTP Error 404: Not Found"}
        compact = server.model_history(history)
        self.assertIn("问题 1", compact[0]["content"])
        self.assertNotIn("HTTP Error 404", str(compact))

    def test_prior_refusal_is_not_treated_as_completed_context(self):
        history = [{"role": "user", "content": "打开知识库"},
                   {"role": "assistant", "content": "抱歉，我不能完成此操作。"}]
        compact = server.model_history(history)
        self.assertIn("未执行任务", compact[-1]["content"])
        self.assertNotIn("抱歉", str(compact))

    @patch("server.pardo_connection.control")
    @patch("server.pardo")
    def test_open_reader_chapter_checks_actual_chapter(self, pardo, control):
        pardo.side_effect = [{"archives": [{"id": 2, "name": "黎明之剑"}]},
                             {"chapters": [{"title": "第一章"}, {"title": "第四十四章 农奴与自由民"}]}]
        control.side_effect = [{"state": {"revision": 3}},
                               {"ok": True, "result": {"chapter": "第四十四章 农奴与自由民"}}]
        result = server.open_reader_chapter("阅读模式打开黎明之剑第44章", [], 44)
        self.assertEqual(result["tool"], "reader")
        self.assertEqual(control.call_args_list[-1].args[1]["chapter_index"], 1)

    def test_model_json_string_and_fence_are_parsed(self):
        self.assertEqual(server.parse_decision('"{\\"tool\\":\\"chat\\",\\"reply\\":\\"完成\\"}"'),
                         {"tool": "chat", "reply": "完成"})
        self.assertEqual(server.parse_decision('```json\n{"tool":"archives"}\n```'), {"tool": "archives"})

    def test_gateway_dsml_tool_call_is_parsed(self):
        raw = '< | DSML | invoke name="ui_command">\n< | DSML | parameter name="body" string="false">{"action":"ui.inspect"}</ | DSML | parameter>\n</ | DSML | invoke>'
        self.assertEqual(server.parse_decision(raw), {"tool": "ui_command", "body": {"action": "ui.inspect"}})

    @patch("server.pardo_connection.control", return_value={"revision": 1})
    @patch("server.pardo")
    def test_invalid_tool_response_is_retried_then_reported(self, pardo, _control):
        pardo.return_value = {"content": "<unreadable tool call>"}
        with self.assertRaisesRegex(ValueError, "任务尚未执行完成"):
            server.route("执行一项复杂任务", [], "workspace")
        self.assertEqual(pardo.call_count, 3)

    @patch("server.execute")
    @patch("server.route")
    def test_observation_drives_next_step(self, route, execute):
        route.side_effect = [{"tool": "archives"}, {"tool": "chat", "reply": "已完成"}]
        execute.side_effect = [{"reply": "有两个库"}, {"reply": "已完成"}]
        result = server.run_workflow("列出知识库", [], 0, "workspace")
        self.assertEqual(result["reply"], "已完成")
        self.assertEqual(result["steps"][0]["tool"], "archives")
        self.assertEqual(route.call_args_list[1].args[3][0]["reply"], "有两个库")

    @patch("server.execute")
    @patch("server.route")
    def test_model_refusal_is_reported_as_incomplete(self, route, execute):
        route.return_value = {"tool": "chat", "reply": "抱歉，我无法执行这项操作。"}
        execute.return_value = {"reply": "抱歉，我无法执行这项操作。"}
        result = server.run_workflow("打开知识库", [], 0, "workspace")
        self.assertTrue(result["incomplete"])
        self.assertEqual(result["steps"], [])

    @patch("server.execute")
    @patch("server.route")
    def test_duplicate_action_is_not_repeated(self, route, execute):
        route.return_value = {"tool": "create_archive", "name": "A"}
        execute.return_value = {"reply": "已创建", "archive_id": 1}
        result = server.run_workflow("创建 A", [], 0, "workspace")
        self.assertEqual(execute.call_count, 1)
        self.assertEqual(len(result["steps"]), 1)
        self.assertTrue(result["incomplete"])

    @patch("server.reveal_operation", return_value=False)
    @patch("server.pardo")
    def test_pardo_api_supports_query_and_delete(self, pardo, _reveal):
        pardo.return_value = {"ok": True}
        result = server.execute({"tool": "pardo_api", "path": "/api/archive/7", "method": "DELETE"}, 0, "workspace")
        self.assertEqual(result["endpoint"], "/api/archive/7")
        pardo.assert_called_with("/api/archive/7", None, "DELETE")
        server.execute({"tool": "pardo_api", "path": "/api/rewrite_state/7?basic=1", "method": "GET"}, 0, "workspace")
        pardo.assert_called_with("/api/rewrite_state/7?basic=1", None, "GET")


if __name__ == "__main__":
    unittest.main()
