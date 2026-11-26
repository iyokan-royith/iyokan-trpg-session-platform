#!/usr/bin/env python3
"""Summarize observed two-round public load-test telemetry."""
import json, re, sys
from pathlib import Path
folder=Path(sys.argv[1]) if len(sys.argv)>1 else Path(__file__).resolve().parents[1]/"measurements/run-1.5g-2round-v2"
def readj(p):
    try:return json.loads(p.read_text(encoding="utf-8"))
    except Exception:return None
def rows(p):
    try:return [json.loads(x) for x in p.read_text(encoding="utf-8").splitlines() if x.strip()]
    except Exception:return []
def peak(rs,k):
    xs=[r.get(k) for r in rs if isinstance(r.get(k),(int,float))]
    return max(xs) if xs else None
s,c=rows(folder/"server.jsonl"),rows(folder/"client.jsonl")
source=readj(folder/"source-copy-verification.json") or {}
classif=readj(folder/"failure-classification.json") or {}
state=readj(folder/"container-state.json") or {}
config=next((r for r in s if r.get("stage")=="config"),{})
ready=next((r for r in s if r.get("stage")=="listening"),{})
dice=next((r for r in s if r.get("stage")=="bcdice-use-results"),{})
uploads=[r for r in c if r.get("stage")=="round-upload-complete"]
destroys=[r for r in c if r.get("stage")=="round-destroyed"]
rounds=[]
for n in (1,2):
    active=[r for r in s if r.get("clientRound")==n and r.get("clientStage") in ("uploading-images","uploaded")]
    post=[r for r in s if r.get("clientRound")==n and r.get("clientStage")==("between-rounds-after-destroy" if n==1 else "post-destroy-30s")]
    up=next((r for r in uploads if r.get("round")==n),{})
    down=next((r for r in destroys if r.get("round")==n),{})
    rounds.append({"round":n,"bytes":up.get("uploadedBytes"),"images":up.get("uploadedImages"),"uniqueHashes":up.get("uniqueHashCount"),"rooms":len(up.get("perRoomBytes",[])) or down.get("roomsDestroyed"),"perRoomBytes":up.get("perRoomBytes"),"serverRssPeakBytes":peak(active,"rssBytes"),"serverExternalPeakBytes":peak(active,"externalBytes"),"serverArrayBuffersPeakBytes":peak(active,"arrayBuffersBytes"),"cgroupCurrentPeakBytes":peak(active,"cgroupCurrentBytes"),"postDestroyRssBytes":peak(post,"rssBytes"),"postDestroyExternalBytes":peak(post,"externalBytes"),"postDestroyArrayBuffersBytes":peak(post,"arrayBuffersBytes"),"postDestroyCgroupCurrentBytes":peak(post,"cgroupCurrentBytes"),"destroyHealthStatus":down.get("status"),"roomsDestroyed":down.get("roomsDestroyed")})
mid=[r for r in s if r.get("clientStage")=="between-rounds-after-destroy"]
env=(folder/"environment.txt").read_text(encoding="utf-8",errors="replace") if (folder/"environment.txt").exists() else ""
m=re.search(r"requested_container_memory_bytes=(\d+); requested_container_memory_swap_bytes=(\d+)",env)
req={"memoryBytes":int(m.group(1)),"memorySwapBytes":int(m.group(2))} if m else None
cfg=(folder/"container-config.json").read_text(encoding="utf-8",errors="replace").split(maxsplit=2) if (folder/"container-config.json").exists() else []
obs=None
if len(cfg)>=2:
    try:obs={"memoryBytes":int(cfg[0]),"memorySwapBytes":int(cfg[1]),"portMapping":json.loads(cfg[2]) if len(cfg)>2 else None}
    except Exception:obs={"raw":" ".join(cfg)}
validation=next((r.get("validation") for r in c if r.get("stage")=="image-validation" and r.get("validation")),None)
post30=next((r for r in c if r.get("stage")=="post-destroy-30s-health"),None)
summary={"schema":"trpg-public-load-measurement/v1","result":classif.get("category"),"source":source,
"configuration":{"requestedContainerLimits":req,"observedContainerConfig":obs,"profileConfig":config.get("config"),"containerStateAtCapture":state,"rateLimitOverrides500WindowsUnchanged":"RATE_LIMIT_ROOM_CREATE_MAX=500 RATE_LIMIT_WS_CONNECT_MAX=500 RATE_LIMIT_IMAGE_UPLOAD_MAX=500; windows remain 3600000/600000/600000ms" in env},
"bcdice":{"available":ready.get("bcdiceAvailable"),"loaded":ready.get("bcdiceLoaded"),"rollCalls":dice.get("rollCalls"),"actualEvalCalls":dice.get("evalCalls"),"matcherOnlyCalls":dice.get("matcherOnlyCalls"),"nonNullResults":dice.get("nonNullResults"),"failedCalls":dice.get("failedCalls"),"sampleErrors":dice.get("sampleErrors",[])},
"imageValidation":validation,"websockets":{"connections":40 if classif.get("category")=="success" else None,"clientErrors":next((r.get("wsErrors") for r in reversed(c) if "wsErrors" in r),None),"basis":"20 open+snapshot-validated WS connections per completed round."},"rounds":rounds,
"betweenRounds":{"samples":len(mid),"serverRssBytes":mid[0].get("rssBytes") if mid else None,"serverExternalBytes":mid[0].get("externalBytes") if mid else None,"serverArrayBuffersBytes":mid[0].get("arrayBuffersBytes") if mid else None,"cgroupCurrentBytes":mid[0].get("cgroupCurrentBytes") if mid else None,"rooms":mid[0].get("rooms") if mid else None,"storedImageBytes":mid[0].get("storedImageBytes") if mid else None},
"memoryPeaks":{"serverRssBytes":peak(s,"rssBytes"),"serverHeapUsedBytes":peak(s,"heapUsedBytes"),"serverExternalBytes":peak(s,"externalBytes"),"serverArrayBuffersBytes":peak(s,"arrayBuffersBytes"),"containerCgroupPeakBytes":peak(s,"cgroupPeakBytes"),"containerCgroupCurrentPeakBytes":peak(s,"cgroupCurrentBytes"),"loadGeneratorRssBytes":peak(c,"rssBytes"),"loadGeneratorReportedMaxRssBytes":peak(c,"maxRssBytes"),"roundTwoMinusRoundOneCgroupCurrentUploadPeakBytes":rounds[1]["cgroupCurrentPeakBytes"]-rounds[0]["cgroupCurrentPeakBytes"] if all(x["cgroupCurrentPeakBytes"] is not None for x in rounds) else None,"roundTwoMinusRoundOneServerRssPeakBytes":rounds[1]["serverRssPeakBytes"]-rounds[0]["serverRssPeakBytes"] if all(x["serverRssPeakBytes"] is not None for x in rounds) else None,"oomKilled":state.get("OOMKilled"),"lastMemoryEvents":next((r.get("cgroupEvents") for r in reversed(s) if r.get("cgroupEvents")),None)},
"postDestroy30s":post30,"evidenceFiles":["environment.txt","server.jsonl","client.jsonl","server-console.log","client-console.log","container-config.json","container-state.json","docker-stats-final.json","failure-classification.json","source-copy-verification.json"],"unitsNote":"Bytes throughout. cgroupPeakBytes is lifetime peak; per-round cgroupCurrentPeakBytes is sampled memory.current, not a reset per-round memory.peak."}
out=folder/"measurement.json"
out.write_text(json.dumps(summary,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
print(json.dumps(summary,ensure_ascii=False))
