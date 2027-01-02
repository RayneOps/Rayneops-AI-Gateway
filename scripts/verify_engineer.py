"""Run only against a new local cluster. Never use a configured database."""
from pathlib import Path
import json,os,secrets,subprocess,sys,tempfile,time,re

forge=Path(sys.argv[1]).resolve()
only=set(sys.argv[2:])
logs=Path(tempfile.mkdtemp(prefix="gateway-evidence-"))
print("Evidence",logs)
results={}
with tempfile.TemporaryDirectory(prefix="gateway-test-") as folder:
    tmp=Path(folder)
    env={k:v for k,v in os.environ.items() if k.upper() in {
        "PATH","PATHEXT","SYSTEMROOT","WINDIR","SYSTEMDRIVE","COMSPEC","USERPROFILE","APPDATA","LOCALAPPDATA",
        "PROGRAMFILES","PROGRAMFILES(X86)","PROCESSOR_ARCHITECTURE","NUMBER_OF_PROCESSORS","HOME","VIRTUAL_ENV"}}
    empty=tmp/"empty"
    empty.touch()
    env.update(TEMP=folder,TMP=folder,DOTENV_CONFIG_PATH=str(empty),CLIENT_KEY_PEPPER=secrets.token_hex(32),
               FORGE_CONTROLLED="1",FORGE_PYTHON=sys.executable,PYTHONUTF8="1",OPENBLAS_NUM_THREADS="1",
               FORGE_BRIDGE=str(forge/"tests/engineering/engineer_bridge.py"))
    def run(label):
        if only and label not in only:return
        start=time.monotonic()
        args=["npm.cmd","run",label]+(["--","--maxWorkers=1"] if label=="test:unit" else [])
        r=subprocess.run(args,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
        output=re.sub(r"\x1b\[[0-9;]*m","",r.stdout.decode("utf8","replace"))
        for k,v in env.items():
            if k.endswith(("URL","PEPPER")):output=output.replace(v,"[redacted]")
        output=re.sub(r'(?i)^.*(?:authorization|password|pepper|api[_-]?key|bearer |postgres://|cookie:|prompt:).*$','[redacted]',output,flags=re.M)
        (logs/(label.replace(":","-")+".log")).write_text(output,encoding="utf8")
        results[label]=dict(exit=r.returncode,seconds=round(time.monotonic()-start,2))
        (logs/"matrix.json").write_text(json.dumps(results))
        print(label,results[label])
    for label in ["typecheck","lint","build","test:unit"]:run(label)
    if not only or only.intersection({"test:integration","test:browser"}):

        owner,app=secrets.token_hex(24),secrets.token_hex(24)
        def docker(*args,sql=""):
            return subprocess.check_output(["docker",*args],input=sql.encode(),env=dict(env,POSTGRES_PASSWORD=owner)).decode().strip()
        cid=docker("run","--rm","-d","--pull=never","-e","POSTGRES_PASSWORD","-p","127.0.0.1::5432","postgres:16-alpine")
        if not re.fullmatch("[0-9a-f]{64}",cid):raise SystemExit("Unexpected container ID")
        try:
            port=int(docker("port",cid,"5432/tcp").split(":")[-1])
            for _ in range(90):
                try:
                    docker("exec",cid,"pg_isready","-h","127.0.0.1","-U","postgres")
                    break
                except subprocess.CalledProcessError:time.sleep(1)
            docker("exec","-i",cid,"psql","-X","-U","postgres","-v","ON_ERROR_STOP=1",
                   sql=f"CREATE ROLE rayneops_app LOGIN PASSWORD '{app}';")
            env.update(DATABASE_URL=f"postgres://rayneops_app:{app}@127.0.0.1:{port}/postgres",
                       MIGRATION_DATABASE_URL=f"postgres://postgres:{owner}@127.0.0.1:{port}/postgres")
            run("test:integration")
            run("test:browser")
        finally:
            docker("stop",cid)
sys.exit(int(any(v["exit"] for v in results.values())))
