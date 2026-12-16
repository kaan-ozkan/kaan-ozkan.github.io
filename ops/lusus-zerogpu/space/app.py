import os
os.environ.setdefault('LUSUS_STATE_DIR','/tmp/lusus-state')
os.environ.setdefault('HF_HUB_DISABLE_TELEMETRY','1')
os.environ.setdefault('GRADIO_ANALYTICS_ENABLED','False')
from lusus.zerogpu_host import build_app

demo=build_app()
if __name__=='__main__':demo.launch(server_name='0.0.0.0',server_port=7860,show_error=False)
