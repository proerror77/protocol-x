"""Loopback adapter connecting TOC Web to the TocOperations@3.7.0 Clearwater Bay Gov-Police Sandbox."""
import os
from typing import Literal

from fastapi import HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

CLEARWATER = os.environ.get('TOC_CLEARWATER_DRILL') == '1'
EVENT = 'futu-womens-cwb-2027'


class WaveInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    wave: int = Field(strict=True, ge=1, le=4)


class DirectiveInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    agency: Literal['HKPF', 'TD_ETCC', 'FSD_EMS', 'JOINT_COMMAND']
    controlMode: Literal['open', 'tidal_single_lane', 'permit_and_player_only', 'emergency_all_hold']
    maxVehiclesPer15Min: int = Field(strict=True, ge=0, le=120)
    addedDelayMinutes: int = Field(strict=True, ge=0, le=240)
    reason: str = Field(min_length=2, max_length=400)


class TicketInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    op: Literal['create_priority_wave', 'advance'] = 'advance'
    ticketId: str = Field(default='', max_length=120)
    step: Literal['', 'relay', 'ack', 'clear', 'deny'] = ''
    referenceCode: str = Field(default='', max_length=80)
    approvedQuota: int = Field(default=0, ge=0, le=120)
    notes: str = Field(default='', max_length=400)


def _check_drill_header(request: Request):
    if request.headers.get('x-toc-drill') != 'synthetic':
        raise HTTPException(403, '缺少隔离沙盘操作头')


def register_clearwater(app, read, gateway):
    def verify_release():
        health = read(gateway + '/health')
        if health.get('ontologyRelease') != os.environ.get('TOC_EXERCISE_RELEASE'):
            raise ValueError('Unexpected Clearwater ontology release')

    @app.get('/api/clearwater/summary')
    def summary():
        try:
            verify_release()
            return read(gateway + '/clearwater/summary', os.environ['EIGOS_DEV_TOKEN'])
        except (OSError, ValueError, KeyError, TypeError):
            raise HTTPException(503, '清水湾政警沙盘网关暂不可用') from None

    @app.post('/api/clearwater/wave')
    def advance_wave(body: WaveInput, request: Request):
        _check_drill_header(request)
        try:
            verify_release()
            return read(gateway + '/clearwater/wave', os.environ['EIGOS_DEV_TOKEN'], body.model_dump())
        except (OSError, ValueError, KeyError, TypeError):
            raise HTTPException(409, '沙盘波次切换未确认，请刷新后核实') from None

    @app.post('/api/clearwater/directive')
    def issue_directive(body: DirectiveInput, request: Request):
        _check_drill_header(request)
        try:
            verify_release()
            return read(gateway + '/clearwater/directive', os.environ['EIGOS_DEV_TOKEN'], body.model_dump())
        except (OSError, ValueError, KeyError, TypeError):
            raise HTTPException(409, '政警管制令录入被拒绝，请检查联络官席位或版本') from None

    @app.post('/api/clearwater/ticket')
    def mutate_ticket(body: TicketInput, request: Request):
        _check_drill_header(request)
        try:
            verify_release()
            return read(gateway + '/clearwater/ticket', os.environ['EIGOS_DEV_TOKEN'], body.model_dump())
        except (OSError, ValueError, KeyError, TypeError):
            raise HTTPException(409, '政警协同单状态流转被拒绝，请刷新核实当前状态') from None
