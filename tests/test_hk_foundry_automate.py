def test_configure_automate_and_scenarios_payloads_and_idempotency():
    from foundry.scripts.configure_automate_and_scenarios import (
        PLAN_A_TRANSFER_ID,
        PLAN_B_SPARE_VEHICLE_ID,
        PLAN_B_TRANSFER_ID,
        RULE_DRIVER_SLA,
        RULE_FLIGHT_DELAY,
        RULE_HOTEL_HOLD,
        SCENARIO_PLAN_A,
        SCENARIO_PLAN_B,
        provision_for_principal,
    )

    state = {"workflows": [], "rules": [], "scenarios": [], "staged_actions": []}
    seq = [0]

    def fake_http(method, url, payload, headers, timeout_s):
        assert headers["Authorization"] == "Bearer test-jwt"
        assert headers["Host"] == "protocolx.mandonothing.com"
        if url.endswith("/identity"):
            return 200, {"owner": "9c7f10721a96362d"}
        if url.endswith("/ontology/services/workflows"):
            return 200, {"workflows": list(state["workflows"])}
        if url.endswith("/ontology/services/save_workflow"):
            seq[0] += 1
            wf = {"id": f"00000000-0000-4000-8000-{seq[0]:012d}", "name": payload["name"], "body": payload}
            state["workflows"].append(wf)
            return 200, wf
        if url.endswith("/ontology/services/rules"):
            return 200, {"rules": list(state["rules"])}
        if url.endswith("/ontology/services/save_rule"):
            seq[0] += 1
            rule = {"id": f"00000000-0000-4000-9000-{seq[0]:012d}", "name": payload["name"], "body": payload}
            state["rules"].append(rule)
            return 200, rule
        if "/ontology/scenarios" in url and method == "GET":
            return 200, {"scenarios": list(state["scenarios"])}
        if url.endswith("/ontology/scenarios") and method == "POST":
            seq[0] += 1
            sc = {"id": f"00000000-0000-4000-a000-{seq[0]:012d}", "name": payload["name"], "revision": 1}
            state["scenarios"].append(sc)
            return 200, sc
        if url.endswith("/ontology/query"):
            target_id = payload["query"]["where"]["id"]
            if target_id == PLAN_A_TRANSFER_ID:
                return 200, {
                    "items": [
                        {
                            "ref": {"type": "TransferLeg", "id": PLAN_A_TRANSFER_ID},
                            "revision": 2,
                            "properties": {
                                "pickupAt": "2026-11-23T15:00:00Z",
                                "eventId": "golf-hkg-arrivals-demo",
                                "vehicleId": "demo-car-time",
                            },
                        }
                    ]
                }
            return 200, {"items": []}
        if url.endswith("/ontology/actions"):
            state["staged_actions"].append(payload)
            return 200, {"ok": True}
        return 404, {"error": "not_found"}

    def offline(*args):
        raise AssertionError("offline plan must not contact gateway")

    plan = provision_for_principal(gateway_url="", token="", http_call=offline)
    assert plan["dry_run"] and len(plan["workflows"]) == 2 and len(plan["rules"]) == 3

    def failed_inventory(method, url, payload, headers, timeout_s):
        if url.endswith("/ontology/services/rules"):
            return 503, {}
        return fake_http(method, url, payload, headers, timeout_s)

    failed = provision_for_principal(
        gateway_url="http://127.0.0.1:8787", token="test-jwt", host_header="protocolx.mandonothing.com",
        http_call=failed_inventory, dry_run=False,
    )
    assert failed["errors"] and not any(state.values())

    # Run 1: creates 2 workflows, 3 rules, 2 scenarios + stages 2 actions inside scenarioId
    res1 = provision_for_principal(
        gateway_url="http://127.0.0.1:8787",
        token="test-jwt",
        host_header="protocolx.mandonothing.com",
        http_call=fake_http, dry_run=False,
    )
    assert res1["errors"] == []
    assert len(res1["workflows"]["created"]) == 2
    assert {r["name"] for r in res1["rules"]["created"]} == {RULE_FLIGHT_DELAY, RULE_DRIVER_SLA, RULE_HOTEL_HOLD}
    assert {s["name"] for s in res1["scenarios"]["created"]} == {SCENARIO_PLAN_A, SCENARIO_PLAN_B}

    # Verify process dwell notify rule & staged ReplaceVehicle inside Scenario B
    sla_rule = next(r["body"] for r in state["rules"] if r["name"] == RULE_DRIVER_SLA)
    assert sla_rule["process"] == {"type": "TransferLegDispatchStateLog", "to": "assigned", "dwellSeconds": 900}
    assert "notify" in sla_rule and "workflow" not in sla_rule

    assert len(state["staged_actions"]) == 2
    act_a, act_b = state["staged_actions"]
    assert act_a["action"] == "ReschedulePickup"
    assert act_a["scenarioId"] == state["scenarios"][0]["id"]
    assert act_a["input"]["pickupAt"] == "2026-11-23T15:45:00Z"

    assert act_b["action"] == "ReplaceVehicle"
    assert act_b["scenarioId"] == state["scenarios"][1]["id"]
    assert act_b["input"]["previousVehicle"] == {"type": "Vehicle", "id": "demo-car-time"}
    assert act_b["input"]["allocations"][0]["resource"] == {"type": "Vehicle", "id": PLAN_B_SPARE_VEHICLE_ID}

    # Run 2: 100% idempotent — 0 created, 0 errors, no extra staged actions
    res2 = provision_for_principal(
        gateway_url="http://127.0.0.1:8787",
        token="test-jwt",
        host_header="protocolx.mandonothing.com",
        http_call=fake_http, dry_run=False,
    )
    assert res2["errors"] == []
    assert res2["workflows"]["created"] == [] and len(res2["workflows"]["existing"]) == 2
    assert res2["rules"]["created"] == [] and len(res2["rules"]["existing"]) == 3
    assert res2["scenarios"]["created"] == [] and len(res2["scenarios"]["existing"]) == 2
    assert len(state["staged_actions"]) == 2


def test_wrong_event_does_not_create_demo_configuration():
    from foundry.scripts.configure_automate_and_scenarios import provision_for_principal

    def fake_http(method, url, payload, headers, timeout_s):
        if url.endswith("/identity"):
            return 200, {"owner": "test-owner"}
        if url.endswith("/ontology/query"):
            return 200, {"items": [{
                "ref": {"type": "TransferLeg", "id": "dispatch-time-001"},
                "revision": 2,
                "properties": {"eventId": "other", "pickupAt": "2026-11-23T15:00:00Z"},
            }]}
        assert url.endswith(("/workflows", "/rules", "/scenarios?ontology=TocOperations"))
        return 200, {"items": []}

    result = provision_for_principal(gateway_url="", token="test", dry_run=False, http_call=fake_http)
    assert result["errors"] == [{"step": "demo_transfer"}]
