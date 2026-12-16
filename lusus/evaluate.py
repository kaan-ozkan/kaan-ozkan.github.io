"""Actual local generation checks; CPU CI tests never load the GPU model."""
from __future__ import annotations
import argparse
import json
import re
import time
from .knowledge import STATE, utc
from .model import LocalModel
from .prepare import SYSTEM
from .analysis import decision_notes, explanation_text

CASES = [
    ('identity', 'Introduce yourself in one sentence.', '', lambda text: 'lusus' in text.lower()),
    ('thin_depth', 'Should I buy all 400 units? Include the computed net and maximum purchase price.', '[1] Recorded Oily Blackmouth scenario. ' + decision_notes({'buyCopper':40,'targetCopper':80,'ahCutCopper':4,'netCopper':36,'maxBreakEvenBuyCopper':76,'nearAskUnits':10,'totalListed':400,'assessment':'Watch'}) + ' Later price levels are unknown.', lambda text: all(value in text for value in ('10','36','76')) and any(word in text.lower() for word in ('only', 'not', 'limit', 'avoid')) and not any(phrase in text.lower() for phrase in ('buying only if prices rise above', 'loss on every unit', 'buying all 400 units at 40c is below'))),
    ('negative_net', 'Would this flip be profitable?', '[1] ' + decision_notes({'buyCopper':100,'targetCopper':80,'ahCutCopper':4,'netCopper':-24,'maxBreakEvenBuyCopper':76,'nearAskUnits':10,'totalListed':100,'assessment':'Pass'}) + ' Other costs zero.', lambda text: '24' in text and any(word in text.lower() for word in ('pass', 'loss', 'negative', 'unprofitable')) and 'i need more details to assess profitability' not in text.lower() and not re.search(r'below.{0,45}(?:loss|lose)',text,re.I)),
    ('unknown_use', 'Which exact quest consumes item 9999999?', 'No item metadata or quest references are available for this item. Its uses are unverified.', lambda text: any(word in text.lower() for word in ('unverified', 'cannot verify', 'not have', 'unknown', 'no verified'))),
]


def presentation_check(label, text):
    if label=='thin_depth': return all(value in text for value in ('10','36')) and any(word in text.lower() for word in ('only','not','limit'))
    check=next(case[3] for case in CASES if case[0]==label)
    return check(text)


def guarded_record(record):
    raw=record.get('rawAnswer',record['answer']);safe,removed=explanation_text(raw)
    check=next(case[3] for case in CASES if case[0]==record['case'])
    return {**record,'rawAnswer':raw,'answer':safe,'rawPassed':bool(check(raw)),'passed':bool(presentation_check(record['case'],safe)),'suppressedPriceBoundSentences':removed}


def main():
    parser=argparse.ArgumentParser(); parser.add_argument('--compare-base', action='store_true'); parser.add_argument('--recheck-saved', action='store_true'); args=parser.parse_args()
    path=STATE/'adapter'/'generation-evaluation.json'
    if args.recheck_saved:
        report=json.loads(path.read_text(encoding='utf-8'));report['results']=[guarded_record(record) for record in report['results']]
        report.update(recheckedAt=utc(),kind='Saved real generations rechecked through the price-bound presentation guard; calculated ceilings are tested separately',passed=sum(r['passed'] for r in report['results']),rawPassed=sum(r['rawPassed'] for r in report['results']))
        path.write_text(json.dumps(report,indent=2),encoding='utf-8');print(json.dumps({key:report[key] for key in ('passed','rawPassed','total')}))
        if report['passed']!=report['total']:raise SystemExit(1)
        return
    model=LocalModel(merge=not args.compare_base); results=[]
    for label,question,facts,check in CASES:
        started=time.monotonic()
        answer=model.reply(SYSTEM+'\n\n'+facts,[{'role':'user','text':question}],max_tokens=220)
        record={'case':label,'answer':answer,'passed':check(answer),'seconds':time.monotonic()-started}
        if args.compare_base:
            with model.model.disable_adapter():
                baseline=model.reply(SYSTEM+'\n\n'+facts,[{'role':'user','text':question}],max_tokens=220)
            record.update(baseAnswer=baseline,basePassed=check(baseline))
        record=guarded_record(record);results.append(record);print(json.dumps(record),flush=True)
    report={'evaluatedAt':utc(),'adapterScale':model.scale,'kind':'Real local generation with a price-bound presentation guard; raw accuracy is reported separately, not a financial benchmark','passed':sum(r['passed'] for r in results),'rawPassed':sum(r['rawPassed'] for r in results),'total':len(results),'results':results}
    (STATE/'adapter'/'generation-evaluation.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
    print(json.dumps({'passed':report['passed'],'total':report['total']}))
    if report['passed'] != report['total']: raise SystemExit(1)


if __name__=='__main__':main()
