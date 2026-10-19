"""Cooperative stop for one explicitly owned collection job; no network calls."""
from __future__ import annotations
import asyncio
import json
from pathlib import Path
import threading
import time
import uuid

_STOP_EVENT: threading.Event | None = None


class CollectionStopped(RuntimeError):
    pass


def current_stop_event():
    return _STOP_EVENT


def atomic_job_write(path: Path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(f'.{path.name}.{uuid.uuid4().hex}.tmp')
    try:
        temp.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
        # Windows readers can briefly deny replacement while polling this file.
        # Retry only the local rename, never the collection or a game request.
        for attempt in range(6):
            try:
                temp.replace(path)
                break
            except PermissionError:
                if attempt == 5: raise
                time.sleep(.02 * (attempt + 1))
    finally:
        temp.unlink(missing_ok=True)


async def run_stoppable(factory, stop_file: str = '', *, interval: float = .1):
    global _STOP_EVENT
    if not stop_file:
        return await factory()
    previous = _STOP_EVENT
    _STOP_EVENT = threading.Event()
    event = _STOP_EVENT
    task = None
    watcher = None
    try:
        path = Path(stop_file)
        if path.exists():
            event.set()
            raise CollectionStopped('已停止，未开始采集')
        task = asyncio.create_task(factory())

        async def watch():
            while not path.exists():
                await asyncio.sleep(interval)
            event.set()
        watcher = asyncio.create_task(watch())
        await asyncio.wait([task, watcher], return_when=asyncio.FIRST_COMPLETED)
        if event.is_set():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            raise CollectionStopped('已停止：不再采集新目标；已入库数据保留')
        return await task
    finally:
        for item in (watcher, task):
            if item and not item.done(): item.cancel()
        await asyncio.gather(*(item for item in (watcher, task) if item), return_exceptions=True)
        _STOP_EVENT = previous
