import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from fastapi.testclient import TestClient

from app.main import create_app


class AgentConsoleTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Path(self.tmp.name) / "agent.db"
        self.client = TestClient(create_app(self.db))
        self.dispatcher = {"X-Demo-Role": "dispatcher", "X-Demo-Actor": "demo-dispatcher"}
        self.staff = {"X-Demo-Role": "staff", "X-Demo-Actor": "demo-staff"}

    def tearDown(self):
        self.tmp.cleanup()

    def test_ontology_overview_agent_plan_and_execution(self):
        overview = self.client.get("/api/events/golf-demo/ontology/overview", headers=self.dispatcher)
        self.assertEqual(overview.status_code, 200)
        snap = overview.json()
        self.assertEqual(snap["ontology_id"], "golf.v1")
        self.assertGreater(len(snap["tasks"]), 0)
        self.assertGreater(len(snap["resources"]), 0)

        self.assertEqual(self.client.get("/api/events/golf-demo/ontology/overview", headers=self.staff).status_code, 403)
        missing = self.client.post("/api/events/golf-demo/agent/chat", headers=self.dispatcher,
                                   json={"prompt": "换车", "selected_task_id": "removed"})
        self.assertEqual(missing.status_code, 409)

        # Staff cannot invoke central dispatch agent
        denied = self.client.post(
            "/api/events/golf-demo/agent/chat",
            headers=self.staff,
            json={"prompt": "生成当前调度计划"},
        )
        self.assertEqual(denied.status_code, 403)

        # Dispatcher chats with Ontology Agent to generate an executable plan
        chat = self.client.post(
            "/api/events/golf-demo/agent/chat",
            headers=self.dispatcher,
            json={"prompt": "给故障任务换备用车"},
        )
        self.assertEqual(chat.status_code, 200)
        body = chat.json()
        self.assertTrue(body["plan"])
        step = body["plan"][0]
        self.assertEqual(step["action_type"], "replace_resource")

        # Execute the Agent-generated plan step against real Ontology actions endpoint
        executed = self.client.post(
            "/api/events/golf-demo/actions",
            headers=self.dispatcher,
            json={
                "action_type": step["action_type"],
                "target_ref": step["target_ref"],
                "expected_version": step["expected_version"],
                "idempotency_key": "agent-test-exec-0001",
                "parameters": step["parameters"],
            },
        )
        self.assertEqual(executed.status_code, 200)

    def test_hk_default_endpoints_and_overrides(self):
        def endpoints():
            base = "/api/events/golf-demo"
            state = self.client.get(base + "/tak/map-state", headers=self.dispatcher).json()
            video = self.client.get(base + "/livekit/video-channels", headers=self.dispatcher).json()
            return state["ots_map_url"], state["ots_dashboard_url"], video["default_rtc_url"]

        with patch.dict("os.environ", {}, clear=True):
            self.assertEqual(endpoints(), ("https://47.242.62.124/map", "https://47.242.62.124/dashboard",
                                           "wss://47.242.62.124:9443/rtc"))
        with patch.dict("os.environ", {"OPS_TAK_COT_HOST": "tak.example",
                                       "OPS_TAK_DASHBOARD_URL": "https://dispatch.example/control",
                                       "OPS_LIVEKIT_PUBLIC_URL": "wss://rtc.example/rtc"}, clear=True):
            self.assertEqual(endpoints(), ("https://tak.example/map", "https://dispatch.example/control",
                                           "wss://rtc.example/rtc"))

    def test_livekit_video_channels_discovery(self):
        res = self.client.get("/api/events/golf-demo/livekit/video-channels", headers=self.dispatcher)
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertIn("default_rtc_url", data)
        self.assertIn("channels", data)
