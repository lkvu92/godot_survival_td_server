"""Network-only P3.12.1 generator for a separate Linux load machine.

The controller must provision and seed synthetic users on an isolated database,
then copy this file, logging_virtual_user_sim.py and a mode-0600 JSON config to
the generator. The config contains temporary tokens; output contains metrics only.
Nakama URLs must be loopback endpoints of SSH tunnels to the isolated nodes.
"""
import argparse
import base64
import asyncio
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import json
import math
import os
from pathlib import Path
import re
import stat
import time
from urllib.parse import urlsplit

import aiohttp
import psutil

from logging_virtual_user_sim import (
    _extract_waves, _wave_counts_sum, _http_post_json, build_wave_counters,
)

STAGE = "stage_flame_frontier"


def percentile(values, pct):
    if not values:
        return None
    rows = sorted(values)
    return round(rows[math.ceil(pct * len(rows)) - 1], 2)


def summary(values):
    return {"n": len(values), "p50_ms": percentile(values, .50),
            "p95_ms": percentile(values, .95), "p99_ms": percentile(values, .99)}


def save_report(path, value):
    pending = path.with_name(path.name + ".tmp")
    pending.write_text(json.dumps(value, indent=2), encoding="utf8")
    pending.replace(path)


def load_config(path):
    if os.name == "posix" and stat.S_IMODE(path.stat().st_mode) & 0o077:
        raise ValueError("Config with temporary tokens must be mode 0600")
    config = json.loads(path.read_text(encoding="utf8"))
    if config.get("test_marker") != "c277_disposable_p3121":
        raise ValueError("Missing disposable test marker")
    if not re.fullmatch(r"[a-z0-9_]{8,32}", str(config.get("run_id", ""))):
        raise ValueError("Unique lowercase run_id required")
    urls = config.get("urls")
    if not isinstance(urls, list) or len(urls) != 2 or any(
        urlsplit(url).scheme != "http" or urlsplit(url).hostname not in ("127.0.0.1", "localhost")
        for url in urls
    ):
        raise ValueError("Two loopback HTTP tunnel URLs required")
    if config.get("minutes") not in (30, 60) or config.get("interval_seconds") != 12:
        raise ValueError("Run must last 30 or 60 minutes at a 12-second cadence")
    if config.get("background_ws") not in (500, 1000) or len(config.get("actors", [])) != 75:
        raise ValueError("Expected 500 or 1000 background WS and 75 synthetic actors")
    if not isinstance(config.get("server_key"), str) or not config["server_key"]:
        raise ValueError("Missing disposable Nakama server key")
    for actor in config["actors"]:
        if not all(actor.get(key) for key in ("token", "hero_id", "ctx_base", "user_id")):
            raise ValueError("Incomplete synthetic actor")
    if len({a["user_id"] for a in config["actors"]}) != 75:
        raise ValueError("Repeated actor")
    for actor in config["actors"]:
        segment = actor["token"].split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(segment + "=" * (-len(segment) % 4)))
        if claims.get("uid") != actor["user_id"] or claims.get("exp", 0) < time.time() + config["minutes"] * 60 + 120:
            raise ValueError("Actor token mismatch or insufficient lifetime")
    return config


def workload_complete(result, minutes):
    rounds = minutes * 5
    expected = {name: rounds * 75 for name in ("start_stage", "award_stage_progression", "settlement_retry")}
    sweeps = sum(len(range(j % 6, 75, 6)) for j in range(rounds))
    ws = result.get("background_ws", 500)
    expected.update(background_ping=ws * rounds, background_list=ws * rounds,
                    start_sweep=sweeps, finish_sweep=sweeps)
    return (result["generator_seconds"] >= minutes * 60 and len(result["windows"]) == minutes
            and not result["errors"] and not result["background_errors"]
            and result["completed_games"] == rounds * 75
            and all(result["rpc"].get(k, {}).get("n") == n for k, n in expected.items()))


def play(url, user, tag, round_number, actor_index):
    samples = []
    settled = False

    def rpc(name, params):
        nonlocal settled
        request = {**user["ctx_base"], **params}
        endpoint = url + "/v2/rpc/" + name + "?unwrap"
        headers = {"Authorization": "Bearer " + user["token"], "Content-Type": "application/json"}
        started = time.perf_counter()
        _, status, body, error = _http_post_json(endpoint, headers, request, timeout_s=6)
        if status == 0 and name in ("start_stage", "award_stage_progression", "settle_combat_items"):
            samples.append(("transport_retry", 1))
            time.sleep(.25)
            _, status, body, error = _http_post_json(endpoint, headers, request, timeout_s=6)
        if error or status != 200 or not isinstance(body, dict) or body.get("success") is not True:
            code = body.get("code", "UNKNOWN") if isinstance(body, dict) else "UNKNOWN"
            raise RuntimeError(name + ":" + str(code)[:40])
        kind = "settlement_retry" if name == "award_stage_progression" and settled else name
        if name == "award_stage_progression":
            settled = True
        body.pop("_p397", None)
        trace = body.pop("_p396", {})
        if kind == "award_stage_progression":
            samples.extend(("award." + k, trace[k]) for k in ("sqlMs", "commitMs") if k in trace)
        body.pop("p37", None)
        samples.append((kind, round((time.perf_counter() - started) * 1000, 3)))
        return body

    request = {"stage_id": STAGE, "level_id": "legend", "hero_id": user["hero_id"],
               "request_id": tag, "combat_items_protocol": 1, "stage_plan_version": 1}
    if user.get("enemy_catalog_ver") and user["enemy_catalog_ver"] != "0":
        request["enemy_catalog_version"] = user["enemy_catalog_ver"]
    started = rpc("start_stage", request)
    run_id = started["run_id"]
    plan = started.get("encounter_plan")
    if not plan:
        plan = rpc("get_stage_plan", {"run_id": run_id})["encounter_plan"]
    skills = started.get("wave_skill_ids") or []
    pouch = rpc("prepare_combat_items", {"run_id": run_id, "mode": "campaign"})["pouch"]
    rpc("settle_combat_items", {"run_id": run_id, "mode": "campaign", "close": True,
                                "current": pouch["current"], "events": []})
    report = {"run_id": run_id, "stage_id": STAGE, "difficulty_id": "legend",
              "hero_id": user["hero_id"], "won": True, "base_exp": int(plan.get("total_exp") or 0),
              "killed_enemies": _wave_counts_sum(plan) or int(plan["total_count"]),
              "objective_hp_ratio": 1.0, "wave_reached": len(_extract_waves(plan)),
              "wave_skill_ids": skills,
              "wave_counters": build_wave_counters(plan, len(skills))}
    paid = rpc("award_stage_progression", report)
    replay = rpc("award_stage_progression", report)
    if paid != replay:
        raise RuntimeError("REPLAY_MISMATCH")
    if actor_index % 6 == round_number % 6:
        sweep = rpc("start_sweep", {"stage_id": STAGE, "level_id": "legend",
                                    "hero_id": user["hero_id"], "rounds": 6,
                                    "request_id": tag + "_sweep"})
        session_id = sweep["session"]["session_id"]
        done = rpc("finish_sweep", {"session_id": session_id, "max_cost_gems": 100000})
        if done["session"]["status"] != "completed" or done["session"]["completed_rounds"] != 6:
            raise RuntimeError("SWEEP_INCOMPLETE")
    return samples


async def run(config, output):
    urls, users = config["urls"], config["actors"]
    rounds = config["minutes"] * 60 // 12
    ws_count = config["background_ws"]
    sockets, reader_tasks = [], []
    timings, errors, background_errors, windows = [], Counter(), Counter(), []
    completed = 0
    with ThreadPoolExecutor(max_workers=80) as pool:
        async with aiohttp.ClientSession(
            connector=aiohttp.TCPConnector(limit=1300), timeout=aiohttp.ClientTimeout(total=30)
        ) as client:
            gate = asyncio.Semaphore(12)

            async def connect(index):
                async with gate:
                    url = urls[index % 2]
                    async with client.post(url + "/v2/account/authenticate/custom?create=true",
                                           auth=aiohttp.BasicAuth(config["server_key"], ""),
                                           json={"id": f"p3121_background_{index:06}"}) as response:
                        body = await response.json()
                        if response.status != 200 or not body.get("token"):
                            raise RuntimeError("Background auth failed")
                        token = body["token"]
                    ws = await client.ws_connect(url + "/ws", params={
                        "token": token, "format": "json", "status": "false"})
                    inbox = asyncio.Queue()

                    async def read_frames():
                        try:
                            async for frame in ws:
                                if frame.type == aiohttp.WSMsgType.TEXT:
                                    message = frame.json()
                                    if "cid" in message:
                                        inbox.put_nowait(message)
                        finally:
                            inbox.put_nowait(None)

                    reader_tasks.append(asyncio.create_task(read_frames()))
                    sockets.append((ws, inbox, url, token))

            await asyncio.gather(*(connect(i) for i in range(ws_count)))
            if len(sockets) != ws_count:
                raise RuntimeError("Background connection count mismatch")
            loop = asyncio.get_running_loop()
            start = loop.time()
            psutil.cpu_percent()
            proc = psutil.Process()
            cpu0 = sum(proc.cpu_times()[:2])

            async def at(offset):
                await asyncio.sleep(max(0, start + offset - loop.time()))

            async def actor(index, user):
                nonlocal completed
                for round_number in range(rounds):
                    await at(round_number * 12 + index * 12 / 75)
                    try:
                        tag = f"{config['run_id']}_{round_number}_{index}"
                        samples = await loop.run_in_executor(pool, play, urls[index % 2], user,
                                                             tag, round_number, index)
                        timings.extend(samples)
                        completed += 1
                    except Exception as error:
                        label = str(error) if type(error) is RuntimeError and re.fullmatch(r"[a-z_]+:[A-Z_0-9]{1,40}", str(error)) else type(error).__name__
                        errors[label] += 1

            async def background(index, item):
                ws, inbox, url, token = item
                for round_number in range(rounds):
                    await at(round_number * 12 + index * 12 / ws_count)
                    try:
                        cid = str(round_number)
                        t = time.perf_counter()
                        await ws.send_json({"cid": cid, "ping": {}})
                        while True:
                            message = await asyncio.wait_for(inbox.get(), timeout=6)
                            if message is None:
                                raise RuntimeError("WS_CLOSED")
                            if message.get("cid") == cid:
                                if "pong" not in message:
                                    raise RuntimeError("WS_NOT_PONG")
                                break
                        timings.append(("background_ping", (time.perf_counter() - t) * 1000))
                        t = time.perf_counter()
                        async with client.post(url + "/v2/rpc/list_servers?unwrap=true",
                                               headers={"Authorization": "Bearer " + token},
                                               json={}) as response:
                            body = await response.json(content_type=None)
                            if response.status != 200 or "servers" not in body:
                                raise RuntimeError("LIST_SERVERS_FAILED")
                        timings.append(("background_list", (time.perf_counter() - t) * 1000))
                    except Exception as error:
                        background_errors[type(error).__name__] += 1

            async def checkpoint():
                cursor = 0
                for minute in range(config["minutes"]):
                    await at((minute + 1) * 60)
                    batch = timings[cursor:]
                    cursor = len(timings)
                    window = {"minute": minute + 1, "completed": completed,
                              "errors": dict(errors), "background_errors": dict(background_errors),
                              "rpc": {kind: summary([ms for name, ms in batch if name == kind])
                                      for kind in ("start_stage", "award_stage_progression",
                                                   "settlement_retry", "background_ping", "background_list",
                                                   "award.sqlMs", "award.commitMs")}}
                    windows.append(window)
                    save_report(output, {"status": "running", "windows": windows})
                    print("minute", minute + 1, "games", completed, "errors", sum(errors.values()), flush=True)
                    print("WINDOW", json.dumps(window), flush=True)

            try:
                await asyncio.gather(checkpoint(), *(actor(i, user) for i, user in enumerate(users)),
                                     *(background(i, item) for i, item in enumerate(sockets)))
            finally:
                await asyncio.gather(*(ws.close() for ws, *_ in sockets), return_exceptions=True)
                for task in reader_tasks:
                    task.cancel()
                await asyncio.gather(*reader_tasks, return_exceptions=True)
            elapsed = loop.time() - start
            cpu = (sum(proc.cpu_times()[:2]) - cpu0) / elapsed
            result = {"status": "finished", "background_ws": ws_count, "generator_seconds": elapsed,
                      "generator_process_cores": round(cpu, 3),
                      "generator_host_cpu_pct": psutil.cpu_percent(),
                      "expected_games": rounds * len(users), "completed_games": completed,
                      "errors": dict(errors), "background_errors": dict(background_errors),
                      "windows": windows,
                      "rpc": {kind: summary([ms for name, ms in timings if name == kind])
                              for kind in sorted({name for name, _ in timings})}}
            result["run_id"] = config["run_id"]
            if not workload_complete(result, config["minutes"]):
                result["status"] = "incomplete"
            save_report(output, result)
            return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("config", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--check-config", action="store_true")
    args = parser.parse_args()
    cfg = load_config(args.config)
    if args.check_config:
        print("PASS disposable", cfg["background_ws"], "WS / 75 gameplay config", cfg["minutes"], "minutes")
    else:
        if args.output.exists():
            raise SystemExit("Output exists; refusing to overwrite evidence")
        try:
            result = asyncio.run(run(cfg, args.output))
        except (Exception, KeyboardInterrupt) as exc:
            partial = json.loads(args.output.read_text()) if args.output.exists() else {}
            partial.update(status="interrupted", run_id=cfg["run_id"], reason=type(exc).__name__)
            save_report(args.output, partial)
            raise
        if result["status"] != "finished":
            raise SystemExit(1)
