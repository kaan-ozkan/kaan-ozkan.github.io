"""Bind model history and recommendations to the exact current analysis."""
import re
from .analysis import ROUTES

ALIASES = r'(?:alliance|horde|blackk?\s*water|neutral|bw)'


def requested_route(text, fallback):
    match = re.search(rf'\b({ALIASES})\s*(?:→|->|\bto\b)\s*({ALIASES})\b', text, re.I)
    if not match:
        if re.search(r'\b(?:reverse (?:the )?route|other way(?: around)?|opposite direction)\b',text,re.I):return '-'.join(reversed(fallback.split('-')))
        return fallback
    names = [name.lower().replace(' ', '') for name in match.groups()]
    names = [name if name in ('alliance','horde') else 'neutral' for name in names]
    route = '-'.join(names)
    if route not in ROUTES: raise ValueError('Choose a route between Blackwater and Alliance or Horde.')
    return route


def resolve_request(body):
    route = requested_route(body['messages'][-1]['text'], body.get('route','neutral-alliance'))
    result = {**body, 'route':route}
    if route != body.get('route') and body.get('feeRoute') != route:
        result.pop('fee',None)
    return result


def analysis_context(body, snapshot, subjects):
    route = body['route']; destination = ROUTES[route][1]
    return {'scope':body.get('scope','item'),'itemId':body.get('itemId') if body.get('scope','item')=='item' else None,
        'route':route,'fee':body.get('fee',snapshot['markets'][destination].get('fee',.15 if destination=='neutral' else .05)),
        'costCopper':body.get('costCopper',0),'pricingMode':body.get('pricingMode','conservative'),'resaleFraction':body.get('resaleFraction',1),
        'version':snapshot.get('fingerprint',snapshot.get('fetchedAt')),'sourceTimes':{name:data['snapshot'] for name,data in snapshot['markets'].items()},'subjects':list(subjects)}


def current_messages(messages, context):
    """Legacy/unlabelled or different-route turns are display history, not facts.
    Retain only consecutive completed pairs in the current analysis context.
    """
    recent=[]
    for i in range(0,len(messages)-1,2):
        pair=messages[i:i+2]
        if len(pair)==2 and all(message.get('context')==context for message in pair):
            recent.extend({'role':message['role'],'text':message['text']} for message in pair)
        else: recent=[]
    return [*recent, {'role':'user','text':messages[-1]['text']}]


def grounded_overview(text, calculations, stale_replies=()):
    """Reject stale recommendation IDs; show an explicitly calculated summary.
    This uses no second model call and consumes no retry quota.
    """
    allowed={trade['itemId'] for trade in calculations}
    mentioned={int(a or b) for a,b in re.findall(r'\((?:ID\s*[:#]?\s*)?(\d{2,8})\)|\bID\s*[:#]?\s*(\d{2,8})\b',text,re.I)}
    names={trade['name'].casefold() for trade in calculations}
    headings={re.sub(r'\s*\([^)]*\)\s*$','',name).strip().casefold() for name in re.findall(r'\*\*([^*\n]+)\*\*\s*:',text)}
    generic={'buy','watch','pass','risks','risk','opportunities','assessment','summary','candidate','buy candidate','recommendations','liquidity','depth','profit','verdict'}
    repeated=any(' '.join(text.split()).casefold()==' '.join(old.split()).casefold() for old in stale_replies)
    if not repeated and not (mentioned-allowed) and not (headings-names-generic): return text,'model'
    lines=['Calculated route summary — the model explanation did not match the current analysis and was suppressed.']
    for trade in calculations:
        lines.append(f"{trade['name']} (ID {trade['itemId']}): {trade['netCopper']}c/unit before expiry losses; {trade['nearAskUnits'] if trade['nearAskUnits'] is not None else 'unknown'} units within +5%; estimated demand {trade['estimatedUnitsPerDay']} units/day. {trade['assessment']}.")
    return '\n\n'.join(lines),'calculation'
