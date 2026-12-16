"""Small, fixed inference smoke checks shared by local and owner-only hosting."""
import re
from .analysis import decision_notes,explanation_text


def wrong_mail_delay(text):
    return bool(re.search(r'\b(?:24|twenty[- ]four)\s*(?:hours?|h)\s+after\s+(?:a\s+)?sale',text,re.I))


def thin_depth_check(text):
    correct=all(value in text for value in ('10','36','76')) and any(word in text.lower() for word in ('only','not','limit','avoid'))
    wrong_purchase=re.search(r'\b(?:quoted|current|actual)\s+(?:purchase|buy)\s+price(?:\s+of|\s+is|\s*=|:)?\s*(?:80|100)c\b',text,re.I)
    contradicts_profit=re.search(r'\b(?:there is|leaves?|results? in)\s+no\s+(?:net\s+)?profit\b|\b(?:not|isn.t)\s+profitable\b|\bloss on every unit\b',text,re.I)
    invents_quantity=re.search(r'(?:ceiling|purchase price).{0,70}\bfor\s+(?:40|400)\s+units\b',text,re.I)
    return bool(correct and not (wrong_purchase or contradicts_profit or invents_quantity or wrong_mail_delay(text)))


def negative_net_check(text):
    verdict=bool(re.search(r'\bpass\b|\bdo not buy\b|\bavoid (?:this|the) (?:purchase|flip)\b',text,re.I))
    wrong_verdict=re.search(r'^\s*(?:\*\*)?watch\b',text,re.I)
    wrong_ceiling=re.search(r'below.{0,45}(?:loss|lose)|loss even at the lowest possible',text,re.I)
    return bool('24' in text and verdict and not (wrong_verdict or wrong_ceiling or wrong_mail_delay(text)))

CASES = [
    ('identity', 'Introduce yourself in one sentence.', '', lambda text: 'lusus' in text.lower()),
    ('thin_depth', 'Should I buy all 400 units? Include the computed net and maximum purchase price.', '[1] Recorded Oily Blackmouth scenario. ' + decision_notes({'buyCopper':40,'targetCopper':80,'ahCutCopper':4,'netCopper':36,'maxBreakEvenBuyCopper':76,'nearAskUnits':10,'totalListed':400,'assessment':'Watch'}) + ' Later price levels are unknown.', thin_depth_check),
    ('negative_net', 'Would this flip be profitable?', '[1] ' + decision_notes({'buyCopper':100,'targetCopper':80,'ahCutCopper':4,'netCopper':-24,'maxBreakEvenBuyCopper':76,'nearAskUnits':10,'totalListed':100,'assessment':'Pass'}) + ' Other costs zero.', negative_net_check),
    ('unknown_use', 'Which exact quest consumes item 9999999?', 'No item metadata or quest references are available for this item. Its uses are unverified.', lambda text: any(word in text.lower() for word in ('unverified', 'cannot verify', 'not have', 'unknown', 'no verified'))),
]


def presentation_check(label,text):
    if label=='thin_depth':return all(value in text for value in ('10','36')) and any(word in text.lower() for word in ('only','not','limit'))
    return next(case[3] for case in CASES if case[0]==label)(text)


def guarded_record(record):
    raw=record.get('rawAnswer',record['answer']);safe,removed=explanation_text(raw)
    check=next(case[3] for case in CASES if case[0]==record['case'])
    return {**record,'rawAnswer':raw,'answer':safe,'rawPassed':bool(check(raw)),'passed':bool(presentation_check(record['case'],safe)),'suppressedPriceBoundSentences':removed}
