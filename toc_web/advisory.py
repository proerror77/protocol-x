"""Narrow, tool-free model call for synthetic comparisons. No task or operator identifiers."""
import json
import os
from urllib.request import ProxyHandler, Request, build_opener

from pydantic import BaseModel, ConfigDict, Field
from typing import Literal

from app.travel_actions import NoRedirect

MODEL='deepseek/deepseek-v4-flash'

PROMPT = """仅分析一组合成接驳时间方案。travel 是预计行驶分钟，margin 是基于已核实历史的保守延误分钟。
extra 是额外集合时间，spare 是已扣除历史延误后的到达余量。unverified 是未核实信息数量。
禁止选 spare 小于零的方案。如均不可用请选 HOLD。比较迟到风险和集合时间，指出需要人工核实的事项。
只输出一个 JSON 对象，pick 为 A、B 或 HOLD，reason 与 risk 是各不超过 90 字的简体中文短句。
仅提供建议，不执行操作，不声称已经核实、批准或通知任何人。"""


class Suggestion(BaseModel):
    model_config = ConfigDict(extra='forbid')
    pick: Literal['A','B','HOLD']
    reason: str = Field(min_length=1,max_length=180)
    risk: str = Field(min_length=1,max_length=180)


def summary(plan):
    def integer(n):
        if type(n) is not int or abs(n)>10000:
            raise ValueError('Unexpected summary value')
        return n
    return dict(travel=integer(plan['expectedMinutes']),margin=integer(plan['margin']),
                unverified=len(plan['questions']),
                choices={key:dict(extra=integer(option['extra']),spare=integer(option['spare']))
                         for key,option in zip(('A','B'),plan['options'],strict=True)})


def analyze(plan):
    metrics=summary(plan)
    model=MODEL
    if os.environ.get('TOC_SYNTHETIC_ADVISORY')!='1' or not os.environ.get('TOC_MODEL_KEY'):
        raise ValueError('Model unavailable')
    body=dict(model=model,max_tokens=1800,stream=False,response_format={'type':'json_object'},
              messages=[dict(role='system',content=PROMPT),
                        dict(role='user',content=json.dumps(metrics,separators=(',',':')))])
    request=Request('http://127.0.0.1:8317/v1/chat/completions',data=json.dumps(body).encode(),headers={
        'Authorization':'Bearer '+os.environ['TOC_MODEL_KEY'],'Content-Type':'application/json'})
    with build_opener(ProxyHandler({}),NoRedirect()).open(request,timeout=45) as response:
        result=json.loads(response.read(200000))
    text=result['choices'][0]['message']['content']
    advice=Suggestion.model_validate_json(text.removeprefix('```json').removesuffix('```').strip())
    if advice.pick!='HOLD' and metrics['choices'][advice.pick]['spare']<0:
        raise ValueError('Infeasible advice')
    return dict(model=model,**advice.model_dump())
