"""Exercise real WASAPI capture using two quiet, independent playback processes."""
import array
import cmath
import math
import os
import subprocess
import sys
import tempfile
import time
import wave
from pathlib import Path
from threading import Thread

if len(sys.argv) > 1 and sys.argv[1] == "tone":
    import winsound
    with tempfile.TemporaryDirectory() as folder:
        path = os.path.join(folder, "tone.wav")
        rate, hz = 48000, int(sys.argv[2])
        pcm = array.array("h", (int(1200*math.sin(2*math.pi*hz*i/rate)) for i in range(rate)))
        with wave.open(path, "wb") as f:
            f.setparams((1,2,rate,0,"NONE","NONE"))
            f.writeframes(pcm.tobytes())
        winsound.PlaySound(path, winsound.SND_FILENAME | winsound.SND_ASYNC | winsound.SND_LOOP)
        time.sleep(45)
    sys.exit()

helper = Path("build/native/lianbo-audio.exe").resolve()
def record(mode, target=""):
    p = subprocess.Popen([helper,mode,target],stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    try:
        chunks = bytearray()
        def drain():
            while block := p.stdout.read(8192):
                chunks.extend(block)
        thread = Thread(target=drain)
        thread.start()
        time.sleep(1.7)
    finally:
        p.terminate()
        p.wait()
        thread.join()
    if len(chunks)<96000: raise RuntimeError((len(chunks),p.stderr.read()))
    data=array.array("h",chunks[-96000:])[::2]
    def amplitude(hz):
        return round(2*abs(sum(v*cmath.exp(-2j*math.pi*hz*i/48000) for i,v in enumerate(data)))/len(data),1)
    return amplitude(600),amplitude(1400)

players=[subprocess.Popen([sys.executable,__file__,"tone",str(hz)]) for hz in (600,1400)]
try:
    time.sleep(.6)
    system=record("default")
    isolated=record("process",str(players[0].pid))
    print("600/1400 Hz amplitudes:", "endpoint",system,"process",isolated)
    assert min(system)>5 and isolated[0]>5 and isolated[1]<isolated[0]*0.03
finally:
    for p in players: p.terminate()
    for p in players: p.wait()
