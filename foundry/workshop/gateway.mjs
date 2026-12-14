import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {root,dir,engine,installation} from './runtime.mjs';

const {createHostApp} = await engine('apps/gateway/host');
const {startGateway} = await engine('apps/gateway/start');
const express = createRequire(resolve('package.json'))('express');
const data = process.env.TOC_GEODATA;
const ui = process.argv.includes('--prebuilt') ? dir : resolve(root,'workshop');
if (process.env.HOST !== '127.0.0.1' || process.env.EIGOS_AUTH_MODE !== 'development')
  throw Error('Loopback exercise gateway only');
await startGateway(installation,(config,db,capabilities,options) =>
  createHostApp(config,db,capabilities,installation.model.document.id,undefined,undefined,{
    ...options,
    workbench: {
      wasm: Boolean(data),
      brand:'MDN Foundry · TOC 演练',
      stylesheet:'/workbench/toc.css',
      mountAssets(app) {
        app.get('/workbench/app.js',(_,res)=>res.sendFile(resolve(ui,'entry.js')));
        app.get('/workbench/toc.css',(_,res)=>res.sendFile(resolve(ui,'toc.css')));
        if (data) {
          app.use('/workbench/geo/cesium',express.static(resolve(data,'cesium-1.130.0')));
          app.use('/workbench/geo/hk',express.static(resolve(data,'hk-terrain')));
        }
      },
    },
  }));
