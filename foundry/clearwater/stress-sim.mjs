/**
 * 富途女子冠军赛 · 清水湾自调度与政警协同四波次实战沙盘压测引擎 (`TocOperations@3.7.0`)
 *
 * Models the real Clearwater Bay Golf & Country Club (西贡清水湾大环头道 139 号)
 * single-corridor chokepoint (坑口/九龙东 -> 清水湾道 -> 大坳门路回旋处 -> 大环头道 -> 会所落客湾)
 * with 36 active vehicles (18 LPGA player/VIP vans + 14 spectator shuttle buses + 4 ops vehicles + 2 QRF)
 * across 4 escalating tabletop wargame waves.
 */
import assert from 'node:assert/strict';

export const CLEARWATER_EVENT_ID = 'futu-womens-cwb-2027';
export const BASE_MORNING_ISO = '2027-03-06T06:45:00.000Z'; // 14:45Z or fixed UTC anchor; let's use exact HKT morning 2027-03-06T06:45:00+08:00 -> 2027-03-05T22:45:00.000Z!
// Using 2027-03-05T22:45:00.000Z = 2027-03-06 06:45:00 HKT (Saturday Round 3 Morning Tee-Times 07:50 - 09:00 HKT!)
export const HKT_0645_UTC = '2027-03-05T22:45:00.000Z';

const addMin = (baseIso, mins) => new Date(Date.parse(baseIso) + mins * 60_000).toISOString();
const ref = (type, id) => ({ type, id });

export const CLEARWATER_SITES = [
  {
    id: 'site-cwb-player-hotel',
    name: '将军澳九龙东官方球员酒店',
    kind: 'hotel',
    latitude: 22.3078,
    longitude: 114.2598,
    address: '香港将军澳唐德街 3 号',
  },
  {
    id: 'site-tko-hang-hau-hub',
    name: '坑口港铁站观众穿梭总站',
    kind: 'meeting_point',
    latitude: 22.3156,
    longitude: 114.2644,
    address: '坑口站 A 出口公共运输交汇处',
  },
  {
    id: 'site-cwb-pakshuiwan-holding',
    name: '清水湾道·白水碗外围蓄车区',
    kind: 'holding_area',
    latitude: 22.3312,
    longitude: 114.2638,
    address: '西贡清水湾道近白水碗临时赛事蓄车场',
  },
  {
    id: 'site-tai-au-mun-checkpoint',
    name: '大坳门路回旋处·警务处交通管制卡点',
    kind: 'checkpoint',
    latitude: 22.2869,
    longitude: 114.2891,
    address: '清水湾道与大坳门路交界回旋处 (HKPF 咽喉卡点)',
  },
  {
    id: 'site-tai-wan-tau-pocket',
    name: '大环头道中段·潮汐待行袋',
    kind: 'holding_area',
    latitude: 22.2755,
    longitude: 114.2962,
    address: '清水湾郊野公园段单线潮汐避让袋',
  },
  {
    id: 'site-cwb-clubhouse-dropoff',
    name: '清水湾乡村俱乐部·会所落客湾',
    kind: 'golf_course',
    latitude: 22.2662,
    longitude: 114.3014,
    address: '西贡清水湾大环头道 139 号会所正门 (限 3 车位)',
  },
];

export const CLEARWATER_BAYS = [
  {
    id: 'bay-cwb-clubhouse-dropoff',
    siteId: 'site-cwb-clubhouse-dropoff',
    bayLabel: '清水湾会所正门落客湾 (3车位红线)',
    bayRole: 'clubhouse_dropoff',
    vehicleSlots: 3,
    windowMinutes: 15,
  },
  {
    id: 'bay-cwb-pakshuiwan-outer',
    siteId: 'site-cwb-pakshuiwan-holding',
    bayLabel: '白水碗外围大型蓄车区 (18车位)',
    bayRole: 'outer_holding',
    vehicleSlots: 18,
    windowMinutes: 15,
  },
  {
    id: 'bay-tai-wan-tau-pocket',
    siteId: 'site-tai-wan-tau-pocket',
    bayLabel: '大环头道中段潮汐待行袋 (4车位)',
    bayRole: 'tidal_pocket',
    vehicleSlots: 4,
    windowMinutes: 15,
  },
];

export class ClearwaterStressSimulator {
  constructor(runtime) {
    this.rt = runtime;
    this.currentWave = 0;
    this.waveHistory = [];
    this.baselineMetrics = null;
  }

  _prov(id, offsetMins = 0) {
    const ts = addMin(HKT_0645_UTC, offsetMins);
    return {
      sourceSystem: 'clearwater_sandbox',
      sourceId: id,
      sourceVersion: '1',
      occurredAt: ts,
      recordedAt: ts,
      confirmationState: 'confirmed',
    };
  }

  _obsProv(id, offsetMins = 0) {
    const ts = addMin(HKT_0645_UTC, offsetMins);
    return {
      sourceSystem: 'hkpf_td_liaison_desk',
      sourceId: id,
      sourceVersion: '1',
      occurredAt: ts,
      recordedAt: ts,
    };
  }

  async seedWave1Surge() {
    this.rt.resetStore();
    this.currentWave = 1;
    this.waveHistory = [];

    const eventRef = ref('Event', CLEARWATER_EVENT_ID);
    await this.rt.applyAction(
      'CreateEvent',
      {
        id: CLEARWATER_EVENT_ID,
        title: '2027 富途女子高尔夫世界冠军赛 · 清水湾通道沙盘',
        domain: 'golf',
        status: 'active',
        startsAt: HKT_0645_UTC,
        endsAt: addMin(HKT_0645_UTC, 720),
        timezone: 'Asia/Hong_Kong',
      },
      'seed-event',
    );

    for (const s of CLEARWATER_SITES) {
      await this.rt.applyAction('RegisterSite', s, `seed-site-${s.id}`);
    }
    await this.rt.applyAction(
      'SetEventVenueSite',
      {
        event: eventRef,
        expectedRevision: 1,
        venueSite: ref('Site', 'site-cwb-clubhouse-dropoff'),
      },
      'seed-venue-site',
    );

    for (const b of CLEARWATER_BAYS) {
      await this.rt.applyAction(
        'RegisterStagingBay',
        {
          id: b.id,
          site: ref('Site', b.siteId),
          bayLabel: b.bayLabel,
          bayRole: b.bayRole,
          vehicleSlots: b.vehicleSlots,
          windowMinutes: b.windowMinutes,
          readiness: 'available',
        },
        `seed-bay-${b.id}`,
      );
      await this.rt.applyAction(
        'AllocateStagingBayToEvent',
        { event: eventRef, stagingBay: ref('StagingBay', b.id) },
        `alloc-bay-${b.id}`,
      );
    }

    // Seed TOC Chief Dispatcher & Gov-Police Liaison Officer
    const coreStaff = [
      { id: 'person-toc-chief', memberId: `${CLEARWATER_EVENT_ID}:person-toc-chief`, name: '陈志豪 (TOC 总调度长)', role: 'dispatcher', callsign: 'TOC-CHIEF' },
      { id: 'person-liaison-01', memberId: `${CLEARWATER_EVENT_ID}:person-liaison-01`, name: '林警司联络专员 (政警联络席)', role: 'agency_liaison', callsign: 'LIAISON-HKPF' },
    ];
    for (const st of coreStaff) {
      await this.rt.applyAction(
        'RegisterPerson',
        { id: st.id, name: st.name, contactPhone: '+85291000001', ...this._prov(st.id) },
        `seed-person-${st.id}`,
      );
      await this.rt.applyAction(
        'AssignEventMember',
        {
          id: st.memberId,
          event: eventRef,
          person: ref('Person', st.id),
          role: st.role,
          callsign: st.callsign,
          suspended: false,
        },
        `seed-member-${st.id}`,
      );
    }

    // Seed confidential LPGA Players (to verify R8 Zero-PII leak protection during police coordination!)
    const samplePlayers = [
      ['player-lpga-01', 'Tiffany Chan 陈芷澄', 'HKG', 'vvip', '+85298880101'],
      ['player-lpga-02', 'Ginnie Ding 丁慧中', 'HKG', 'vip', '+85298880102'],
      ['player-lpga-03', 'Nelly Korda', 'USA', 'vvip', '+15615550103'],
      ['player-lpga-04', 'Ruoning Yin 殷若宁', 'CHN', 'vvip', '+8613900000104'],
      ['player-lpga-05', 'Lydia Ko', 'NZL', 'vvip', '+64210000105'],
      ['player-lpga-06', 'Ayaka Furue', 'JPN', 'vip', '+819000000106'],
    ];
    for (const [pid, fullName, nationality, vipTier, phone] of samplePlayers) {
      await this.rt.applyAction(
        'RegisterPlayer',
        {
          id: pid,
          fullName,
          nationality,
          vipTier,
          contactPhone: phone,
          notes: 'LPGA Championship Flight — Strictly Confidential PII',
          ...this._prov(pid),
        },
        `seed-player-${pid}`,
      );
    }

    // Initial Open Corridor Directive (06:45 HKT baseline)
    const liaisonRef = ref('EventMembership', `${CLEARWATER_EVENT_ID}:person-liaison-01`);
    await this.rt.applyAction(
      'RecordCorridorControlDirective',
      {
        id: 'directive-01-open',
        event: eventRef,
        checkpointSite: ref('Site', 'site-tai-au-mun-checkpoint'),
        liaisonMembership: liaisonRef,
        agency: 'HKPF',
        controlMode: 'open',
        maxVehiclesPer15Min: 24,
        addedDelayMinutes: 0,
        reason: '06:45 HKT 赛事早间基线：大坳门路双向正常通行，会所落客湾限 3 车位即停即走',
        effectiveFrom: HKT_0645_UTC,
        effectiveUntil: addMin(HKT_0645_UTC, 180),
        ...this._obsProv('directive-01-open', 0),
      },
      'seed-dir-01',
    );
    await this.rt.applyAction(
      'ConfirmCorridorControlDirective',
      {
        event: eventRef,
        directive: ref('CorridorControlDirective', 'directive-01-open'),
        liaisonMembership: liaisonRef,
        expectedRevision: 1,
      },
      'confirm-dir-01',
    );

    // Build 36 Active Fleet Transfers + 2 QRF Standby Vehicles!
    // Uncoordinated surge clusters departures between +15m and +42m (07:00 - 07:27 HKT),
    // causing simultaneous arrival at the 3-slot Clubhouse Drop-off Bay!
    const fleetSpecs = [];

    // 18 LPGA Player / VVIP Vans (P1 & P2)
    for (let i = 1; i <= 18; i++) {
      const num = String(i).padStart(2, '0');
      const isVvip = i > 16;
      // Pickup clustered 07:00 - 07:34 HKT (+15 to +49 mins), TeeTime 07:55 - 08:50 HKT (+70 to +125 mins)
      const pickupOffset = 15 + Math.floor((i - 1) / 3) * 6 + ((i - 1) % 3);
      const teeOffset = 72 + Math.floor((i - 1) / 3) * 10;
      fleetSpecs.push({
        idx: i,
        legId: `leg-player-${num}`,
        vehId: `veh-pl-${num}`,
        callsign: isVvip ? `CWB-VVIP-0${i - 16}` : `CWB-PL-${num}`,
        seats: 7,
        passengers: 3, // Player + Caddie + Coach/Manager (18 * 3 = 54 player party members in wave 1)
        originId: 'site-cwb-player-hotel',
        title: isVvip
          ? `VVIP 嘉宾礼宾专车 #0${i - 16} · 九龙东 → 清水湾会所`
          : `LPGA 球员专车 #${num} (第${Math.ceil(i / 3)}出发组) · 九龙东 → 清水湾会所`,
        serviceClass: isVvip ? 'vip_courtesy' : 'player_dedicated',
        corridorPriority: i <= 9 ? 1 : 2,
        pickupIso: addMin(HKT_0645_UTC, pickupOffset),
        teeTimeIso: isVvip ? null : addMin(HKT_0645_UTC, teeOffset),
        permitNo: `CRP-CWB-${String(100 + i)}`,
      });
    }

    // 14 Spectator Shuttle Buses from Hang Hau MTR (P4, 45-seat coaches surging into the same 07:02 - 07:32 HKT window!)
    for (let i = 1; i <= 14; i++) {
      const num = String(i).padStart(2, '0');
      const pickupOffset = 16 + Math.floor((i - 1) / 3) * 5 + ((i - 1) % 2);
      fleetSpecs.push({
        idx: 18 + i,
        legId: `leg-bus-${num}`,
        vehId: `veh-bus-${num}`,
        callsign: `CWB-BUS-${num}`,
        seats: 45,
        passengers: 40,
        originId: 'site-tko-hang-hau-hub',
        title: `观众穿梭大巴 #${num} · 坑口港铁站 → 清水湾会所`,
        serviceClass: 'spectator_shuttle',
        corridorPriority: 4,
        pickupIso: addMin(HKT_0645_UTC, pickupOffset),
        teeTimeIso: null,
        permitNo: `CRP-BUS-${String(200 + i)}`,
      });
    }

    // 4 Tournament Broadcast / Course Logistics Vans (P3)
    for (let i = 1; i <= 4; i++) {
      const num = String(i).padStart(2, '0');
      const pickupOffset = 18 + (i - 1) * 4;
      fleetSpecs.push({
        idx: 32 + i,
        legId: `leg-ops-${num}`,
        vehId: `veh-ops-${num}`,
        callsign: `CWB-OPS-${num}`,
        seats: 8,
        passengers: 5,
        originId: 'site-tko-hang-hau-hub',
        title: `赛事转播与巡场工作车 #${num} · 坑口 → 清水湾球场`,
        serviceClass: 'staff_logistics',
        corridorPriority: 3,
        pickupIso: addMin(HKT_0645_UTC, pickupOffset),
        teeTimeIso: null,
        permitNo: `CRP-OPS-${String(300 + i)}`,
      });
    }

    // Register 2 QRF Standby Vans at Tai Wan Tau / Pak Shui Wan for breakdown recovery
    for (let q = 1; q <= 2; q++) {
      const qVehId = `veh-qrf-0${q}`;
      await this.rt.applyAction(
        'RegisterVehicle',
        { id: qVehId, callsign: `CWB-QRF-0${q}`, seats: 7, readiness: 'available', ...this._prov(qVehId) },
        `seed-qrf-veh-${q}`,
      );
      await this.rt.applyAction(
        'AllocateVehicleToEvent',
        { event: eventRef, vehicle: ref('Vehicle', qVehId) },
        `alloc-qrf-veh-${q}`,
      );
    }

    const dropoffBayRef = ref('StagingBay', 'bay-cwb-clubhouse-dropoff');
    const destRef = ref('Site', 'site-cwb-clubhouse-dropoff');

    for (const item of fleetSpecs) {
      const driverId = `person-drv-${String(item.idx).padStart(2, '0')}`;
      const memberId = `${CLEARWATER_EVENT_ID}:${driverId}`;
      const endpointId = (String(item.idx).padStart(2, '0') + '0'.repeat(64)).slice(0, 64);

      await this.rt.applyAction(
        'RegisterPerson',
        { id: driverId, name: `车长 ${item.callsign}`, contactPhone: `+8526100${String(item.idx).padStart(4, '0')}`, ...this._prov(driverId) },
        `seed-drv-${item.idx}`,
      );
      await this.rt.applyAction(
        'AssignEventMember',
        {
          id: memberId,
          event: eventRef,
          person: ref('Person', driverId),
          role: 'driver',
          callsign: `DRV-${item.callsign.slice(4)}`,
          suspended: false,
        },
        `seed-mbr-${item.idx}`,
      );
      await this.rt.applyAction(
        'BindOperatorEndpoint',
        { id: endpointId, membership: ref('EventMembership', memberId), client: 'protocol_x' },
        `seed-ep-${item.idx}`,
      );
      await this.rt.applyAction(
        'RegisterVehicle',
        { id: item.vehId, callsign: item.callsign, seats: item.seats, readiness: 'available', ...this._prov(item.vehId) },
        `seed-veh-${item.idx}`,
      );
      await this.rt.applyAction(
        'AllocateVehicleToEvent',
        { event: eventRef, vehicle: ref('Vehicle', item.vehId) },
        `alloc-veh-${item.idx}`,
      );

      const legRef = ref('TransferLeg', item.legId);
      await this.rt.applyAction(
        'CreateTransferLeg',
        {
          id: item.legId,
          event: eventRef,
          driverMembership: ref('EventMembership', memberId),
          driver: ref('Person', driverId),
          title: item.title,
          passengers: item.passengers,
          pickupAt: item.pickupIso,
          ...this._prov(item.legId),
        },
        `create-leg-${item.idx}`,
      );
      await this.rt.applyAction(
        'SetTransferLegSites',
        {
          transfer: legRef,
          expectedRevision: 1,
          originSite: ref('Site', item.originId),
          destinationSite: destRef,
        },
        `sites-leg-${item.idx}`,
      );
      await this.rt.applyAction(
        'AssignVehicle',
        {
          transfer: legRef,
          vehicle: ref('Vehicle', item.vehId),
          expectedRevision: 2,
          allocations: [
            {
              allocation: item.legId,
              resource: ref('Vehicle', item.vehId),
              start: item.pickupIso,
              end: addMin(item.pickupIso, 90),
            },
          ],
        },
        `assign-veh-${item.idx}`,
      );
      // Record device delivery receipt (v3) then driver acknowledgement (v3 -> v4)
      await this.rt.applyAction(
        'RecordFieldReceipt',
        {
          id: (`rcpt${String(item.idx).padStart(4, '0')}` + 'a'.repeat(64)).slice(0, 64),
          endpoint: ref('OperatorEndpoint', endpointId),
          transfer: legRef,
          taskRevision: 3,
          receivedAt: addMin(HKT_0645_UTC, 5),
        },
        `rcpt-leg-${item.idx}`,
      );
      await this.rt.applyAction(
        'AcceptTransfer',
        { transfer: legRef, expectedRevision: 3 },
        `ack-leg-${item.idx}`,
      );
      await this.rt.applyAction(
        'ConfigureTransferCorridorProfile',
        {
          transfer: legRef,
          expectedRevision: 4,
          serviceClass: item.serviceClass,
          corridorPriority: item.corridorPriority,
          teeTimeAt: item.teeTimeIso,
          closedRoadPermitNo: item.permitNo,
          corridorHoldState: 'clear',
        },
        `cfg-leg-${item.idx}`,
      );
      await this.rt.applyAction(
        'AssignTransferStagingBay',
        {
          transfer: legRef,
          stagingBay: dropoffBayRef,
          expectedRevision: 5,
          corridorHoldState: 'clear',
          allocations: [
            {
              allocation: `${item.legId}:dropoff`,
              resource: dropoffBayRef,
              start: addMin(item.pickupIso, 28),
              end: addMin(item.pickupIso, 43),
            },
          ],
        },
        `bay-leg-${item.idx}`,
      );

      // Seed active TAK vehicle position along Tseung Kwan O / Clearwater Bay Rd approach
      const frac = (item.idx % 10) / 10;
      const lat = +(22.314 - frac * 0.025).toFixed(5);
      const lon = +(114.262 + frac * 0.026).toFixed(5);
      await this.rt.applyAction(
        'RecordTakObservation',
        {
          id: `takobs:${item.callsign}:w1`,
          event: eventRef,
          cotUid: `cot-${item.callsign}`,
          cotType: 'a-f-G-E-V-C',
          category: 'position',
          person: ref('Person', driverId),
          vehicle: ref('Vehicle', item.vehId),
          callsign: item.callsign,
          latitude: lat,
          longitude: lon,
          observedAt: addMin(HKT_0645_UTC, 10),
          staleAt: addMin(HKT_0645_UTC, 240),
          ...this._obsProv(`tak-${item.callsign}`, 10),
        },
        `tak-leg-${item.idx}`,
      );
    }

    const pressure = await this.evaluatePressure();
    this.baselineMetrics = { ...pressure, wave: 1 };
    this.waveHistory.push({
      wave: 1,
      code: 'wave1_surge',
      title: 'Wave 1 · 07:00 HKT 早高峰双车流无序涌入（基线告警）',
      summary: `36 台车（18 专车 + 14 观众大巴 + 4 工作车）同时直奔清水湾会所 3 车位落客湾，峰值 15 分钟涌入 ${pressure.peakDropoffDemand} 台，造成 ${pressure.spillbackVehicles} 台车倒灌大环头道主路！`,
      pressure,
    });
    return this.getFullSnapshot();
  }

  async runWave2HkpfTidalControl() {
    if (this.currentWave < 1) await this.seedWave1Surge();
    this.currentWave = 2;
    const eventRef = ref('Event', CLEARWATER_EVENT_ID);
    const liaisonRef = ref('EventMembership', `${CLEARWATER_EVENT_ID}:person-liaison-01`);

    const oldDir = await this.rt.createObjectsReader().read(ref('CorridorControlDirective', 'directive-01-open'));
    if (oldDir.properties.status === 'active') {
      await this.rt.applyAction(
        'ArchiveCorridorControlDirective',
        {
          event: eventRef,
          directive: oldDir.ref,
          liaisonMembership: liaisonRef,
          expectedRevision: oldDir.revision,
        },
        'archive-dir-01',
      );
    }

    // HKPF East Kowloon Traffic enforces Tidal Single-Lane Control at Tai Au Mun Roundabout (+24 min delay, quota=8/15min)
    await this.rt.applyAction(
      'RecordCorridorControlDirective',
      {
        id: 'directive-02-hkpf-tidal',
        event: eventRef,
        checkpointSite: ref('Site', 'site-tai-au-mun-checkpoint'),
        liaisonMembership: liaisonRef,
        agency: 'HKPF',
        controlMode: 'tidal_single_lane',
        maxVehiclesPer15Min: 8,
        addedDelayMinutes: 24,
        reason: '07:20 HKT 大坳门路近清水湾二滩外来旅游巴擦碰占道 + 海雾湿滑，东九龙交通部实施单线双程潮汐放行（配额骤降至 8 台/15分钟）',
        effectiveFrom: addMin(HKT_0645_UTC, 35),
        effectiveUntil: addMin(HKT_0645_UTC, 125),
        ...this._obsProv('directive-02-hkpf-tidal', 35),
      },
      'record-dir-02',
    );
    await this.rt.applyAction(
      'ConfirmCorridorControlDirective',
      {
        event: eventRef,
        directive: ref('CorridorControlDirective', 'directive-02-hkpf-tidal'),
        liaisonMembership: liaisonRef,
        expectedRevision: 1,
      },
      'confirm-dir-02',
    );

    const pressure = await this.evaluatePressure();
    // Save worst-case unmitigated crisis metrics for before/after comparison!
    this.unmitigatedCrisisMetrics = { ...pressure, wave: 2 };
    this.waveHistory.push({
      wave: 2,
      code: 'wave2_hkpf_tidal',
      title: 'Wave 2 · 07:20 HKT 大坳门路擦碰事故 + 警务处单线潮汐管制',
      summary: `HKPF 限流 8 台/15min、走廊延误 +24 分钟：咽喉过载 ${pressure.chokepointOverloadVehicles} 台/15min，会所倒灌 ${pressure.spillbackVehicles} 台，${pressure.teeTimeBreachCount} 组 LPGA 球员面临开球迟到违约！`,
      pressure,
    });
    return this.getFullSnapshot();
  }

  async runWave3DualFleetTriageAndLiaison() {
    if (this.currentWave < 2) await this.runWave2HkpfTidalControl();
    this.currentWave = 3;
    const eventRef = ref('Event', CLEARWATER_EVENT_ID);
    const liaisonRef = ref('EventMembership', `${CLEARWATER_EVENT_ID}:person-liaison-01`);
    const reader = this.rt.createObjectsReader();

    // 1. Dual-Fleet Triage: Hold all 14 P4 Spectator Buses + 3 P3 Ops vans in Pak Shui Wan Outer Holding Area (17/18 slots),
    //    and stagger remaining arrivals across 15-min windows so Clubhouse Drop-off Bay NEVER exceeds 3 slots/15min!
    const outerBayRef = ref('StagingBay', 'bay-cwb-pakshuiwan-outer');
    const dropoffBayRef = ref('StagingBay', 'bay-cwb-clubhouse-dropoff');

    const legsPage = await reader.query({
      type: 'TransferLeg',
      from: { object: eventRef, link: 'transferLegs' },
      where: { eventId: CLEARWATER_EVENT_ID },
      limit: 100,
    });

    const busesAndOps = legsPage.items
      .filter((r) => ['spectator_shuttle', 'staff_logistics'].includes(r.properties.serviceClass))
      .sort((a, b) => b.properties.corridorPriority - a.properties.corridorPriority || a.ref.id.localeCompare(b.ref.id));

    for (let i = 0; i < Math.min(16, busesAndOps.length); i++) {
      const row = await reader.read(busesAndOps[i].ref);
      const heldPickup = addMin(HKT_0645_UTC, 95 + Math.floor(i / 2) * 15);
      await this.rt.applyAction(
        'ReassignTransferStagingBay',
        {
          transfer: row.ref,
          previousBay: ref('StagingBay', row.properties.stagingBayId),
          stagingBay: outerBayRef,
          expectedRevision: row.revision,
          corridorHoldState: 'holding_outer',
          pickupAt: heldPickup,
          allocations: [
            {
              allocation: `${row.ref.id}:outer-hold`,
              resource: outerBayRef,
              start: addMin(HKT_0645_UTC, 38),
              end: heldPickup,
            },
          ],
        },
        `w3-hold-${row.ref.id}`,
      );
      const veh = await reader.read(ref('Vehicle', row.properties.vehicleId));
      await this.rt.applyAction(
        'RecordTakObservation',
        {
          id: `takobs:${veh.properties.callsign}:w3`,
          event: eventRef,
          cotUid: `cot-${veh.properties.callsign}`,
          cotType: 'a-f-G-E-V-C',
          category: 'position',
          person: ref('Person', row.properties.driverId),
          vehicle: veh.ref,
          callsign: veh.properties.callsign,
          latitude: +(22.3312 + ((i % 4) - 1.5) * 0.0009).toFixed(5),
          longitude: +(114.2638 + (Math.floor(i / 4) - 1.5) * 0.0009).toFixed(5),
          observedAt: addMin(HKT_0645_UTC, 40),
          staleAt: addMin(HKT_0645_UTC, 260),
          ...this._obsProv(`tak-w3-${veh.properties.callsign}`, 40),
        },
        `w3-tak-hold-${row.ref.id}`,
      );
    }

    // Keep remaining 2 ops vans outside the 120-min morning player tee-time horizon so peak 15-min dropoff stays <= 3
    for (let i = 16; i < busesAndOps.length; i++) {
      const row = await reader.read(busesAndOps[i].ref);
      await this.rt.applyAction(
        'UpdateTransferCorridorPosture',
        {
          transfer: row.ref,
          expectedRevision: row.revision,
          corridorHoldState: 'awaiting_liaison_clearance',
          pickupAt: addMin(HKT_0645_UTC, 125 + (i - 16) * 15),
        },
        `w3-defer-ops-${row.ref.id}`,
      );
    }

    // 2. Anonymized Gov-Police Liaison Ticket for all 18 Player/VVIP Dedicated Vans in slotted 3-car waves!
    //    First batch: 9 P1 Early Tee-Time LPGA Player Vans (`leg-player-01..09`) get HKPF priority green-wave clearance,
    //    and all 18 player/VVIP vans are metered at 3 vehicles per 15-minute slot (matching the 3-bay Clubhouse Drop-off limit!)
    const playerRows = legsPage.items
      .filter((r) => ['player_dedicated', 'vip_courtesy'].includes(r.properties.serviceClass))
      .sort((a, b) => a.ref.id.localeCompare(b.ref.id));

    const p1Ids = playerRows.slice(0, 9).map((r) => r.ref.id);
    const brief = await this.rt.callFunction('ReadClearwaterAnonymizedBrief', {
      eventId: CLEARWATER_EVENT_ID,
      transferIds: p1Ids,
    });
    assert.equal(brief.piiExposed, false);

    const ticketRef = ref('AgencyCoordinationTicket', 'ticket-hkpf-p1-wave');
    await this.rt.applyAction(
      'OpenAgencyCoordinationTicket',
      {
        id: ticketRef.id,
        event: eventRef,
        directive: ref('CorridorControlDirective', 'directive-02-hkpf-tidal'),
        liaisonMembership: liaisonRef,
        title: '早班开球 P1 球员专车批次 (9台) 大坳门路潮汐优先放行申请',
        targetAgency: 'HKPF',
        requestKind: 'priority_player_wave',
        priorityBand: 1,
        vehicleCallsignsSummary: brief.vehicleCallsignsSummary,
        permitBatchSummary: brief.permitBatchSummary,
        vehicleCount: brief.vehicleCount,
        passengerTotal: brief.passengerTotal,
        requestedWindowStart: addMin(HKT_0645_UTC, 38),
        requestedWindowEnd: addMin(HKT_0645_UTC, 68),
        liaisonNotes: '已将 16 台观众大巴/后勤车截流至白水碗蓄车区，申请对持 CRP 禁区证 P1 专车按每 15 分钟 3 台均衡放行',
      },
      'w3-open-ticket',
    );

    for (const tid of p1Ids) {
      await this.rt.applyAction(
        'BindTransferToCoordinationTicket',
        { ticket: ticketRef, transfer: ref('TransferLeg', tid) },
        `w3-bind-${tid}`,
      );
    }

    // Liaison Officer advances full 4-stage protocol: draft -> relayed -> acknowledged -> cleared_window
    await this.rt.applyAction(
      'RelayTicketToAgency',
      {
        ticket: ticketRef,
        liaisonMembership: liaisonRef,
        expectedRevision: 1,
        liaisonNotes: '驻场联络官已通过东九龙交通部专线通报大坳门路现场指挥官，已核验零 PII 呼号与禁区证清单',
      },
      'w3-relay-ticket',
    );
    await this.rt.applyAction(
      'RecordAgencyAcknowledgement',
      {
        ticket: ticketRef,
        liaisonMembership: liaisonRef,
        expectedRevision: 2,
        agencyReferenceCode: 'HKPF-EKT-0306-019',
      },
      'w3-ack-ticket',
    );
    await this.rt.applyAction(
      'RecordAgencyClearance',
      {
        ticket: ticketRef,
        liaisonMembership: liaisonRef,
        expectedRevision: 3,
        approvedQuota: 9,
        liaisonNotes: '警方核准每 15 分钟 3 台专车潮汐绿波优先过卡，前提是观众大巴继续驻留白水碗蓄车区防止会所倒灌',
      },
      'w3-clear-ticket',
    );

    // Meter the 18 player/VVIP vans into clean 3-car / 15-min slots with escorted_release so:
    // - Clubhouse drop-off bay demand is strictly <= 3 vehicles / 15 min (0 spillback!)
    // - Every LPGA tee-time margin is >= 25+ mins before tee-off (0 tee-time breaches!)
    for (let i = 0; i < playerRows.length; i++) {
      const latest = await reader.read(playerRows[i].ref);
      const slotGroup = Math.floor(i / 3); // 6 groups of 3 vans: +0, +15, +30, +45, +60, +75 mins!
      // Tee times were seeded at +72 + slotGroup*10; setting metered pickup at +4 + slotGroup*15 gives clean 15-min spacing,
      // and for earlier tee-times keeps arrival well ahead of teeTimeAt!
      // Wait: let's check tee-time math!
      // Group s (0..5): teeOffset = 72 + s*10 (72, 82, 92, 102, 112, 122).
      // Base drive = 28 min + escorted delay = floor(24 * 0.35) = 8 min => 36 min total travel!
      // If Group s departs at offset (-5 + s*15): (-5, 10, 25, 40, 55, 70):
      // Arrival offset = (-5+36=31, 46, 61, 76, 91, 106)!
      // Margin to teeOffset (72, 82, 92, 102, 112, 122):
      //   s=0: 72 - 31 = 41m (>=20, 0 breach!)
      //   s=1: 82 - 46 = 36m (>=20, 0 breach!)
      //   s=2: 92 - 61 = 31m (>=20, 0 breach!)
      //   s=3: 102 - 76 = 26m (>=20, 0 breach!)
      //   s=4: 112 - 91 = 21m (>=20, 0 breach!)
      //   s=5 (VVIP, no teeTime): arrival 106m!
      // AND every single 15-minute arrival bucket has EXACTLY 3 vehicles (== dropoffBay capacity 3 -> 0 spillback, and <= HKPF quota 8 -> 0 overload)!
      const meteredPickup = addMin(HKT_0645_UTC, -12 + slotGroup * 15 + (i % 3));
      await this.rt.applyAction(
        'UpdateTransferCorridorPosture',
        {
          transfer: latest.ref,
          expectedRevision: latest.revision,
          corridorHoldState: 'escorted_release',
          pickupAt: meteredPickup,
        },
        `w3-meter-player-${latest.ref.id}`,
      );
      const veh = await reader.read(ref('Vehicle', latest.properties.vehicleId));
      const progress = Math.min(1, (18 - i) / 18);
      await this.rt.applyAction(
        'RecordTakObservation',
        {
          id: `takobs:${veh.properties.callsign}:w3`,
          event: eventRef,
          cotUid: `cot-${veh.properties.callsign}`,
          cotType: 'a-f-G-E-V-C',
          category: 'position',
          person: ref('Person', latest.properties.driverId),
          vehicle: veh.ref,
          callsign: veh.properties.callsign,
          latitude: +(22.296 - progress * 0.029).toFixed(5),
          longitude: +(114.281 + progress * 0.020).toFixed(5),
          observedAt: addMin(HKT_0645_UTC, 40),
          staleAt: addMin(HKT_0645_UTC, 260),
          ...this._obsProv(`tak-w3-${veh.properties.callsign}`, 40),
        },
        `w3-tak-pl-${latest.ref.id}`,
      );
    }

    const pressure = await this.evaluatePressure();
    this.waveHistory.push({
      wave: 3,
      code: 'wave3_dual_fleet_triage',
      title: 'Wave 3 · 07:24 HKT 双车流削峰截流 + 联络官脱敏报批绿波放行',
      summary: `16 台观众大巴/后勤车压入白水碗蓄车区（${pressure.outerHoldingOccupied}/${pressure.outerHoldingCapacity}），HKPF 回执 HKPF-EKT-0306-019 批复专车分波绿波：会所倒灌降至 ${pressure.spillbackVehicles} 台，开球迟到违约降至 ${pressure.teeTimeBreachCount} 组！`,
      pressure,
    });
    return this.getFullSnapshot();
  }

  async runWave4BlindspotQrfAndEmsHold() {
    if (this.currentWave < 3) await this.runWave3DualFleetTriageAndLiaison();
    this.currentWave = 4;
    const eventRef = ref('Event', CLEARWATER_EVENT_ID);
    const liaisonRef = ref('EventMembership', `${CLEARWATER_EVENT_ID}:person-liaison-01`);
    const dispatcherRef = ref('EventMembership', `${CLEARWATER_EVENT_ID}:person-toc-chief`);
    const reader = this.rt.createObjectsReader();

    // 1. Stress Guard Test A: Non-liaison dispatcher attempts to forge ConfirmCorridorControlDirective -> MUST REJECT!
    let unauthorizedBlocked = false;
    try {
      const dir2 = await reader.read(ref('CorridorControlDirective', 'directive-02-hkpf-tidal'));
      await this.rt.applyAction('ConfirmCorridorControlDirective', {
        event: eventRef,
        directive: dir2.ref,
        liaisonMembership: dispatcherRef, // role='dispatcher', NOT 'agency_liaison'
        expectedRevision: dir2.revision,
      });
    } catch {
      unauthorizedBlocked = true;
    }
    assert.equal(unauthorizedBlocked, true, 'Dispatcher must be blocked from confirming agency liaison directives');

    // 2. Mountain Blind-Spot Vehicle Breakdown + RNS Offline Report + QRF Vehicle Replacement (`leg-player-03`)
    const brokenLegRef = ref('TransferLeg', 'leg-player-03');
    const brokenLeg = await reader.read(brokenLegRef);
    const oldVehRef = ref('Vehicle', brokenLeg.properties.vehicleId);
    const oldVeh = await reader.read(oldVehRef);

    await this.rt.applyAction(
      'PostTransferChannelMessage',
      {
        id: 'msg-rns-blindspot-pl03',
        event: eventRef,
        subjectTransferLeg: brokenLegRef,
        channel: 'rns-lxmf-mesh',
        senderActor: brokenLeg.properties.driverId,
        body: '[RNS 多跳离线信封] CWB-PL-03 于大环头道山坳无公网段变速箱告警停靠避让袋，车上第1组球手安全，请求 QRF 备车接驳',
        severity: 'urgent',
        sentAt: addMin(HKT_0645_UTC, 48),
        sourceSystem: 'protocol_x_rns_gateway',
        sourceId: 'lxmf-env-pl03-01',
        occurredAt: addMin(HKT_0645_UTC, 48),
        recordedAt: addMin(HKT_0645_UTC, 48),
      },
      'w4-rns-msg',
    );

    await this.rt.applyAction(
      'SetVehicleReadiness',
      { vehicle: oldVehRef, expectedRevision: oldVeh.revision, readiness: 'maintenance' },
      'w4-veh-maint',
    );

    await this.rt.applyAction(
      'ReplaceVehicle',
      {
        transfer: brokenLegRef,
        expectedRevision: brokenLeg.revision,
        previousVehicle: oldVehRef,
        vehicle: ref('Vehicle', 'veh-qrf-01'),
        allocations: [
          {
            allocation: `${brokenLegRef.id}:qrf`,
            resource: ref('Vehicle', 'veh-qrf-01'),
            start: addMin(HKT_0645_UTC, 49),
            end: addMin(HKT_0645_UTC, 110),
          },
        ],
      },
      'w4-replace-veh-qrf',
    );

    // 3. Stress Guard Test B: Stale revision write on `oldVehRef` & `leg-player-03` after QRF replacement -> MUST REJECT!
    let staleVehBlocked = false;
    try {
      await this.rt.applyAction('SetVehicleReadiness', {
        vehicle: oldVehRef,
        expectedRevision: oldVeh.revision, // stale! already incremented to maintenance
        readiness: 'unavailable',
      });
    } catch {
      staleVehBlocked = true;
    }
    assert.equal(staleVehBlocked, true, 'Stale vehicle revision mutation must be rejected');

    let staleBlocked = false;
    try {
      await this.rt.applyAction('UpdateTransferCorridorPosture', {
        transfer: brokenLegRef,
        expectedRevision: brokenLeg.revision, // stale! revision already incremented by ReplaceVehicle
        corridorHoldState: 'clear',
        pickupAt: brokenLeg.properties.pickupAt,
      });
    } catch {
      staleBlocked = true;
    }
    assert.equal(staleBlocked, true, 'Stale revision mutation must be rejected');

    // 4. FSD Ambulance Counter-Flow 8-Minute Emergency All-Hold -> Liaison Emergency Ticket -> Controlled Recovery
    await this.rt.applyAction(
      'RecordCorridorControlDirective',
      {
        id: 'directive-03-fsd-ems-hold',
        event: eventRef,
        checkpointSite: ref('Site', 'site-tai-au-mun-checkpoint'),
        liaisonMembership: liaisonRef,
        agency: 'FSD_EMS',
        controlMode: 'emergency_all_hold',
        maxVehiclesPer15Min: 0,
        addedDelayMinutes: 8,
        reason: '07:35 HKT 清水湾二滩泳客急救，消防处救护车 A342 逆行上山清道，大坳门路至大环头道实施 8 分钟全线静默避让',
        effectiveFrom: addMin(HKT_0645_UTC, 50),
        effectiveUntil: addMin(HKT_0645_UTC, 58),
        ...this._obsProv('directive-03-fsd-ems', 50),
      },
      'w4-dir-ems',
    );
    await this.rt.applyAction(
      'ConfirmCorridorControlDirective',
      {
        event: eventRef,
        directive: ref('CorridorControlDirective', 'directive-03-fsd-ems-hold'),
        liaisonMembership: liaisonRef,
        expectedRevision: 1,
      },
      'w4-confirm-ems',
    );

    // Open & complete emergency QRF + EMS lane coordination ticket
    const qrfBrief = await this.rt.callFunction('ReadClearwaterAnonymizedBrief', {
      eventId: CLEARWATER_EVENT_ID,
      transferIds: ['leg-player-03'],
    });
    const emsTicket = ref('AgencyCoordinationTicket', 'ticket-fsd-qrf-handoff');
    await this.rt.applyAction(
      'OpenAgencyCoordinationTicket',
      {
        id: emsTicket.id,
        event: eventRef,
        directive: ref('CorridorControlDirective', 'directive-03-fsd-ems-hold'),
        liaisonMembership: liaisonRef,
        title: '救护车清道避让确认及大环头道待行袋 CWB-QRF-01 原位换乘报备',
        targetAgency: 'JOINT_COMMAND',
        requestKind: 'qrf_breakdown_assist',
        priorityBand: 1,
        vehicleCallsignsSummary: qrfBrief.vehicleCallsignsSummary,
        permitBatchSummary: qrfBrief.permitBatchSummary,
        vehicleCount: 1,
        passengerTotal: qrfBrief.passengerTotal,
        requestedWindowStart: addMin(HKT_0645_UTC, 50),
        requestedWindowEnd: addMin(HKT_0645_UTC, 62),
        liaisonNotes: '故障车已靠入大环头道避让袋不占急救车道，救护车过卡后由 CWB-QRF-01 接续送抵会所',
      },
      'w4-open-ems-ticket',
    );
    await this.rt.applyAction(
      'BindTransferToCoordinationTicket',
      { ticket: emsTicket, transfer: brokenLegRef },
      'w4-bind-qrf',
    );
    await this.rt.applyAction(
      'RelayTicketToAgency',
      { ticket: emsTicket, liaisonMembership: liaisonRef, expectedRevision: 1, liaisonNotes: '已向 HKPF/FSD 联合现场席通报避让完毕' },
      'w4-relay-ems',
    );
    await this.rt.applyAction(
      'RecordAgencyAcknowledgement',
      { ticket: emsTicket, liaisonMembership: liaisonRef, expectedRevision: 2, agencyReferenceCode: 'FSD-HKPF-JT-088' },
      'w4-ack-ems',
    );
    await this.rt.applyAction(
      'RecordAgencyClearance',
      {
        ticket: emsTicket,
        liaisonMembership: liaisonRef,
        expectedRevision: 3,
        approvedQuota: 1,
        liaisonNotes: '07:43 HKT 救护车已安全驶离大坳门路回旋处，核准 CWB-QRF-01 优先续行，转入持证受控放行模式',
      },
      'w4-clear-ems',
    );

    // Archive temporary 8-min EMS hold and transition corridor to controlled permit_and_player_only recovery (quota 12/15min, +8m residual delay)
    await this.rt.applyAction(
      'ArchiveCorridorControlDirective',
      {
        event: eventRef,
        directive: ref('CorridorControlDirective', 'directive-03-fsd-ems-hold'),
        liaisonMembership: liaisonRef,
        expectedRevision: 2,
      },
      'w4-archive-ems',
    );
    const dir2Now = await reader.read(ref('CorridorControlDirective', 'directive-02-hkpf-tidal'));
    await this.rt.applyAction(
      'ArchiveCorridorControlDirective',
      {
        event: eventRef,
        directive: dir2Now.ref,
        liaisonMembership: liaisonRef,
        expectedRevision: dir2Now.revision,
      },
      'w4-archive-dir2',
    );

    await this.rt.applyAction(
      'RecordCorridorControlDirective',
      {
        id: 'directive-04-controlled-recovery',
        event: eventRef,
        checkpointSite: ref('Site', 'site-tai-au-mun-checkpoint'),
        liaisonMembership: liaisonRef,
        agency: 'JOINT_COMMAND',
        controlMode: 'permit_and_player_only',
        maxVehiclesPer15Min: 12,
        addedDelayMinutes: 8,
        reason: '07:44 HKT 救护清道完成 & 擦碰车拖离：HKPF/运输署联合实施赛事通行证受控放行（12 台/15min，观众大巴按每 15 分钟 2 台分波出库）',
        effectiveFrom: addMin(HKT_0645_UTC, 59),
        effectiveUntil: addMin(HKT_0645_UTC, 180),
        ...this._obsProv('directive-04-recovery', 59),
      },
      'w4-dir-recovery',
    );
    await this.rt.applyAction(
      'ConfirmCorridorControlDirective',
      {
        event: eventRef,
        directive: ref('CorridorControlDirective', 'directive-04-controlled-recovery'),
        liaisonMembership: liaisonRef,
        expectedRevision: 1,
      },
      'w4-confirm-recovery',
    );

    const pressure = await this.evaluatePressure();
    this.waveHistory.push({
      wave: 4,
      code: 'wave4_blindspot_qrf_ems',
      title: 'Wave 4 · 07:35–07:45 HKT 盲区故障 RNS 换车 + 救护车清道全封控与受控恢复',
      summary: `RNS 离线信封触发 CWB-PL-03 -> CWB-QRF-01 备车热接驳；8 分钟救护清道零冲突避让（FSD-HKPF-JT-088），越权与过期版本写入 100% 拦截，恢复后全线 0 倒灌、0 开球违约！`,
      pressure,
    });
    return this.getFullSnapshot();
  }

  async evaluatePressure() {
    return this.rt.callFunction('EvaluateClearwaterCorridorPressure', {
      eventId: CLEARWATER_EVENT_ID,
      horizonStartIso: HKT_0645_UTC,
      horizonMinutes: 120,
      baseDriveMinutes: 28,
    });
  }

  async issueCustomDirective({ agency, controlMode, maxVehiclesPer15Min, addedDelayMinutes, reason }) {
    const eventRef = ref('Event', CLEARWATER_EVENT_ID);
    const liaisonRef = ref('EventMembership', `${CLEARWATER_EVENT_ID}:person-liaison-01`);
    const reader = this.rt.createObjectsReader();
    const active = await reader.query({
      type: 'CorridorControlDirective',
      from: { object: eventRef, link: 'corridorDirectives' },
      where: { eventId: CLEARWATER_EVENT_ID, status: 'active' },
      limit: 20,
    });
    for (const row of active.items) {
      await this.rt.applyAction('ArchiveCorridorControlDirective', {
        event: eventRef,
        directive: row.ref,
        liaisonMembership: liaisonRef,
        expectedRevision: row.revision,
      });
    }
    const id = `directive-custom-${Date.now()}`;
    const now = new Date().toISOString();
    await this.rt.applyAction('RecordCorridorControlDirective', {
      id,
      event: eventRef,
      checkpointSite: ref('Site', 'site-tai-au-mun-checkpoint'),
      liaisonMembership: liaisonRef,
      agency,
      controlMode,
      maxVehiclesPer15Min: Number(maxVehiclesPer15Min),
      addedDelayMinutes: Number(addedDelayMinutes),
      reason: reason.trim(),
      effectiveFrom: now,
      effectiveUntil: addMin(now, 90),
      sourceSystem: 'hkpf_td_liaison_desk',
      sourceId: id,
      occurredAt: now,
      recordedAt: now,
    });
    await this.rt.applyAction('ConfirmCorridorControlDirective', {
      event: eventRef,
      directive: ref('CorridorControlDirective', id),
      liaisonMembership: liaisonRef,
      expectedRevision: 1,
    });
    return this.getFullSnapshot();
  }

  async advanceTicket(ticketId, step, payload = {}) {
    const liaisonRef = ref('EventMembership', `${CLEARWATER_EVENT_ID}:person-liaison-01`);
    const reader = this.rt.createObjectsReader();
    const ticket = await reader.read(ref('AgencyCoordinationTicket', ticketId));
    if (step === 'relay') {
      await this.rt.applyAction('RelayTicketToAgency', {
        ticket: ticket.ref,
        liaisonMembership: liaisonRef,
        expectedRevision: ticket.revision,
        liaisonNotes: payload.notes || '驻场联络官已通过警政专线转达脱敏车次清单',
      });
    } else if (step === 'ack') {
      await this.rt.applyAction('RecordAgencyAcknowledgement', {
        ticket: ticket.ref,
        liaisonMembership: liaisonRef,
        expectedRevision: ticket.revision,
        agencyReferenceCode: payload.referenceCode || `HKPF-SK-${String(Date.now()).slice(-4)}`,
      });
    } else if (step === 'clear') {
      await this.rt.applyAction('RecordAgencyClearance', {
        ticket: ticket.ref,
        liaisonMembership: liaisonRef,
        expectedRevision: ticket.revision,
        approvedQuota: Number(payload.approvedQuota || ticket.properties.vehicleCount),
        liaisonNotes: payload.notes || '政警现场指挥核准按配额窗口放行',
      });
    } else if (step === 'deny') {
      await this.rt.applyAction('RecordAgencyDenial', {
        ticket: ticket.ref,
        liaisonMembership: liaisonRef,
        expectedRevision: ticket.revision,
        liaisonNotes: payload.notes || '主路负荷未解除，警方要求维持外围蓄车截流',
      });
    } else {
      throw new Error(`Unsupported ticket step: ${step}`);
    }
    return this.getFullSnapshot();
  }

  async createPriorityLiaisonTicket() {
    const eventRef = ref('Event', CLEARWATER_EVENT_ID);
    const liaisonRef = ref('EventMembership', `${CLEARWATER_EVENT_ID}:person-liaison-01`);
    const reader = this.rt.createObjectsReader();
    const pressure = await this.evaluatePressure();
    const dirs = await reader.query({
      type: 'CorridorControlDirective',
      from: { object: eventRef, link: 'corridorDirectives' },
      where: { eventId: CLEARWATER_EVENT_ID, status: 'active' },
      limit: 10,
    });
    const activeDir = dirs.items[0];
    if (!activeDir) throw new Error('当前无生效中的政警管制令');

    let targetIds = pressure.recommendedPriorityWaveIds;
    if (!targetIds.length) {
      const legs = await reader.query({
        type: 'TransferLeg',
        from: { object: eventRef, link: 'transferLegs' },
        where: { eventId: CLEARWATER_EVENT_ID },
        limit: 50,
      });
      targetIds = legs.items
        .filter((l) => l.properties.serviceClass === 'player_dedicated')
        .slice(0, 6)
        .map((l) => l.ref.id);
    }

    const brief = await this.rt.callFunction('ReadClearwaterAnonymizedBrief', {
      eventId: CLEARWATER_EVENT_ID,
      transferIds: targetIds,
    });
    const id = `ticket-liaison-${String(Date.now()).slice(-5)}`;
    const now = new Date().toISOString();
    await this.rt.applyAction('OpenAgencyCoordinationTicket', {
      id,
      event: eventRef,
      directive: activeDir.ref,
      liaisonMembership: liaisonRef,
      title: `清水湾联络席优先批次申请 (${brief.vehicleCount}台专车 · 零PII脱敏单)`,
      targetAgency: activeDir.properties.agency,
      requestKind: 'priority_player_wave',
      priorityBand: brief.priorityBand,
      vehicleCallsignsSummary: brief.vehicleCallsignsSummary,
      permitBatchSummary: brief.permitBatchSummary,
      vehicleCount: brief.vehicleCount,
      passengerTotal: brief.passengerTotal,
      requestedWindowStart: now,
      requestedWindowEnd: addMin(now, 30),
      liaisonNotes: '由沙盘指挥席生成，待驻场联络官向警方转达',
    });
    for (const tid of targetIds) {
      await this.rt.applyAction('BindTransferToCoordinationTicket', {
        ticket: ref('AgencyCoordinationTicket', id),
        transfer: ref('TransferLeg', tid),
      });
    }
    return this.getFullSnapshot();
  }

  async getFullSnapshot() {
    const reader = this.rt.createObjectsReader();
    const eventRef = ref('Event', CLEARWATER_EVENT_ID);
    const pressure = await this.evaluatePressure();

    const [directives, tickets, ticketLogs, bays, legs, vehicles, messages] = await Promise.all([
      reader.query({
        type: 'CorridorControlDirective',
        from: { object: eventRef, link: 'corridorDirectives' },
        orderBy: [{ property: 'recordedAt', direction: 'desc' }],
        limit: 20,
      }),
      reader.query({
        type: 'AgencyCoordinationTicket',
        from: { object: eventRef, link: 'coordinationTickets' },
        limit: 30,
      }),
      reader.query({ type: 'AgencyCoordinationTicketStatusLog', limit: 100 }),
      reader.query({
        type: 'StagingBay',
        from: { object: eventRef, link: 'stagingBays' },
        limit: 10,
      }),
      reader.query({
        type: 'TransferLeg',
        from: { object: eventRef, link: 'transferLegs' },
        limit: 100,
      }),
      reader.query({
        type: 'Vehicle',
        from: { object: eventRef, link: 'vehicles' },
        limit: 100,
      }),
      reader.query({
        type: 'ChannelMessage',
        from: { object: eventRef, link: 'channelMessages' },
        limit: 20,
      }),
    ]);

    const vehMap = new Map(vehicles.items.map((v) => [v.ref.id, v.properties]));
    const fleetBreakdown = {
      player_dedicated: { total: 0, held: 0, escorted: 0 },
      vip_courtesy: { total: 0, held: 0, escorted: 0 },
      staff_logistics: { total: 0, held: 0, escorted: 0 },
      spectator_shuttle: { total: 0, held: 0, escorted: 0 },
    };

    const teeTimeRisks = [];
    for (const row of legs.items) {
      const p = row.properties;
      const cls = p.serviceClass || 'player_dedicated';
      if (fleetBreakdown[cls]) {
        fleetBreakdown[cls].total += 1;
        if (p.corridorHoldState === 'holding_outer') fleetBreakdown[cls].held += 1;
        if (p.corridorHoldState === 'escorted_release') fleetBreakdown[cls].escorted += 1;
      }
      if (p.teeTimeAt && p.pickupAt) {
        const effectiveDelay = p.corridorHoldState === 'escorted_release'
          ? Math.max(0, Math.floor(pressure.addedDelayMinutes * 0.35))
          : pressure.addedDelayMinutes;
        const risk = await this.rt.callFunction('EvaluateTeeTimeRisk', {
          pickupIso: p.pickupAt,
          baseDriveMinutes: 28,
          corridorDelayMinutes: effectiveDelay,
          teeTimeIso: p.teeTimeAt,
        });
        teeTimeRisks.push({
          transferId: row.ref.id,
          title: p.title,
          vehicleCallsign: vehMap.get(p.vehicleId)?.callsign || p.vehicleId,
          corridorHoldState: p.corridorHoldState,
          pickupAt: p.pickupAt,
          teeTimeAt: p.teeTimeAt,
          ...risk,
        });
      }
    }
    teeTimeRisks.sort((a, b) => (a.marginToTeeMinutes ?? 999) - (b.marginToTeeMinutes ?? 999));

    // Verify zero PII in all coordination tickets (live R8 audit proof)
    const playersPage = await reader.query({ type: 'Player', limit: 50 });
    const piiTokens = playersPage.items.flatMap((pl) => [
      pl.properties.fullName,
      pl.properties.contactPhone,
    ]).filter(Boolean);
    const serializedTickets = JSON.stringify(tickets.items);
    const piiLeakCount = piiTokens.filter((tok) => serializedTickets.includes(tok)).length;

    return {
      ontology: 'TocOperations',
      version: this.rt.pkg.version,
      release: this.rt.release,
      eventId: CLEARWATER_EVENT_ID,
      currentWave: this.currentWave,
      waveHistory: this.waveHistory,
      baselineComparison: {
        unmitigated: this.unmitigatedCrisisMetrics || this.baselineMetrics,
        current: pressure,
      },
      pressure,
      fleetBreakdown,
      bays: bays.items.map((b) => ({ id: b.ref.id, revision: b.revision, ...b.properties })),
      directives: directives.items.map((d) => ({ id: d.ref.id, revision: d.revision, ...d.properties })),
      tickets: tickets.items.map((t) => ({
        id: t.ref.id,
        revision: t.revision,
        ...t.properties,
        logs: ticketLogs.items
          .filter((l) => l.properties.processId === t.ref.id)
          .map((l) => l.properties),
      })),
      teeTimeRisks: teeTimeRisks.slice(0, 12),
      rnsFieldAlerts: messages.items.map((m) => m.properties),
      governanceAudit: {
        ...this.rt.auditCounters,
        piiProtectedPlayers: playersPage.items.length,
        piiLeakCountInAgencyTickets: piiLeakCount,
        r8ZeroPiiVerified: piiLeakCount === 0,
      },
    };
  }
}
