"""Actual local generation checks; CPU CI tests never load the GPU model."""
from __future__ import annotations
import argparse
import json
import time
from .knowledge import STATE, utc
from .model import LocalModel
from .prepare import SYSTEM

from .evaluation_cases import CASES, guarded_record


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
