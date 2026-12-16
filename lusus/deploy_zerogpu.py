"""CPU-only packaging/deployment. Never activates inference or imports torch."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess

ROOT=Path(__file__).resolve().parents[1]
PUBLIC_MODULES=('__init__.py','analysis.py','conversation.py','evaluation_cases.py','knowledge.py','prepare.py','service.py','consent.py','zerogpu_host.py')
ADAPTER_FILES=('adapter_config.json','adapter_model.safetensors')


def prepare(root=ROOT):
    stage=root/'.local/lusus/zerogpu-stage'
    stage.mkdir(parents=True,exist_ok=True)
    # Exact allowlist: no recursive copy of local state or repository files.
    expected={*('lusus/'+name for name in PUBLIC_MODULES),'app.py','README.md','requirements.txt','manifest.json'}
    for file in stage.rglob('*'):
        if file.is_file() and file.relative_to(stage).as_posix() not in expected:file.unlink()
    (stage/'lusus').mkdir(exist_ok=True)
    for name in PUBLIC_MODULES:shutil.copyfile(root/'lusus'/name,stage/'lusus'/name)
    for name in ('app.py','README.md','requirements.txt'):shutil.copyfile(root/'ops/lusus-zerogpu/space'/name,stage/name)
    manifest={file.relative_to(stage).as_posix():hashlib.sha256(file.read_bytes()).hexdigest() for file in stage.rglob('*') if file.is_file() and file.name!='manifest.json'}
    (stage/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n',encoding='utf-8')
    return stage


def deploy(stage, root=ROOT):
    from huggingface_hub import HfApi,get_token
    from huggingface_hub.errors import RepositoryNotFoundError
    token=get_token()
    if not token:raise RuntimeError('Hugging Face login is missing. Run .local/lusus-env/Scripts/hf.exe auth login. Deployment remains disabled; no GPU was started.')
    api=HfApi(token=token);owner=api.whoami()['name']
    adapter_repo=owner+'/lusus-adapter-private';space_repo=owner+'/lusus-auction-assistant'
    adapter=root/'.local/lusus/adapter'
    for name in ADAPTER_FILES:
        if not (adapter/name).is_file():raise RuntimeError('Missing trained adapter file: '+name)
    try:
        info=api.model_info(adapter_repo)
        if not info.private:raise RuntimeError('Refusing to upload the adapter to an existing public model repository.')
    except RepositoryNotFoundError:api.create_repo(adapter_repo,repo_type='model',private=True)
    for name in ADAPTER_FILES:api.upload_file(path_or_fileobj=adapter/name,path_in_repo=name,repo_id=adapter_repo,repo_type='model',commit_message='Store private Lusus adapter')
    try:
        info=api.space_info(space_repo)
        if info.sdk!='gradio':raise RuntimeError('Existing Space must use Gradio.')
        runtime=api.get_space_runtime(space_repo)
        if 'zero-a10g' not in (runtime.hardware,runtime.requested_hardware):raise RuntimeError('Existing Space is not ZeroGPU. No hardware change or paid fallback was attempted.')
    except RepositoryNotFoundError:
        # Explicit free ZeroGPU request at creation; never provision CPU/paid fallback.
        api.create_repo(space_repo,repo_type='space',private=False,space_sdk='gradio',space_hardware='zero-a10g')
    backend_token=secrets.token_urlsafe(40)
    for key,value in {'LUSUS_ENABLED':'0','LUSUS_BACKEND_TOKEN':backend_token,'HF_TOKEN':token}.items():api.add_space_secret(space_repo,key=key,value=value)
    api.add_space_variable(space_repo,key='LUSUS_ADAPTER_REPO',value=adapter_repo)
    # Reset any experimental revision when deploying the uploaded stable adapter.
    api.add_space_variable(space_repo,key='LUSUS_ADAPTER_REVISION',value='main')
    api.upload_folder(repo_id=space_repo,repo_type='space',folder_path=stage,commit_message='Deploy Lusus ZeroGPU service with inference disabled')
    info=api.space_info(space_repo)
    host=getattr(info,'host',None)
    if not host:raise RuntimeError('Space was deployed disabled, but its hostname is not available yet. Re-run deployment when HF finishes provisioning.')
    if not host.startswith('https://'):host='https://'+host
    from urllib.parse import urlsplit
    url=urlsplit(host)
    if url.scheme!='https' or not url.hostname.endswith('.hf.space') or url.path not in ('','/'):raise RuntimeError('Unexpected Space hostname; Worker secrets were not changed.')
    code_path=root/'.local/lusus/access-code.txt'
    if not code_path.exists():code_path.parent.mkdir(parents=True,exist_ok=True);code_path.write_text(secrets.token_urlsafe(32),encoding='utf-8')
    code=code_path.read_text(encoding='utf-8').strip()
    values={'HF_TOKEN':token,'HF_SPACE_URL':url.scheme+'://'+url.netloc,'LUSUS_BACKEND_TOKEN':backend_token,'CHAT_ACCESS_SHA256':hashlib.sha256(code.encode()).hexdigest()}
    cli=root/'.local/cloudflare-tools/node_modules/wrangler/wrangler-dist/cli.js'
    if not cli.exists():raise RuntimeError('Wrangler is unavailable; the Space remains disabled. Configure Worker secrets using the operations guide.')
    result=subprocess.run(['node',str(cli),'secret','bulk','--config',str(root/'ops/lusus-zerogpu/wrangler.jsonc')],input=json.dumps(values),text=True,encoding='utf-8',errors='replace',capture_output=True,cwd=root,env={**os.environ,'WRANGLER_SEND_METRICS':'false'},check=False)
    if result.returncode:raise RuntimeError('Worker secret upload failed. Provider output was hidden to protect credentials. The Space remains disabled.')
    print('Deployed https://huggingface.co/spaces/'+space_repo+' and configured the Worker. Inference remains DISABLED. Ask for approval before activation or any real inference test.')


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    group=parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--prepare-only',action='store_true');group.add_argument('--deploy',action='store_true')
    args=parser.parse_args();stage=prepare()
    print('Prepared public source allowlist:',stage)
    if args.deploy:
        try:deploy(stage)
        except Exception as error:
            # HF errors can include request details. Only print our own messages.
            message=str(error) if type(error) is RuntimeError else 'Hosting provider refused or could not complete deployment. Check account eligibility and token permissions; no local or paid fallback was used.'
            parser.exit(1,message+'\n')


if __name__=='__main__':main()
