"""Fresh, interactive consent before local GPU work. Never persisted to disk."""
import sys

_approved = set()


def require_gpu_consent(action):
    if action in _approved:
        return
    if not sys.stdin.isatty():
        raise PermissionError(f'Local GPU {action.lower()} requires fresh user confirmation in an interactive terminal. Nothing was started.')
    response = input(f'Lusus will use this computer\'s GPU for {action.lower()}. Type {action} to confirm: ').strip()
    if response != action:
        raise PermissionError('GPU action declined. Nothing was started.')
    _approved.add(action)
