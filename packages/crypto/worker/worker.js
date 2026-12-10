const workerpool = require('workerpool')
const { pedersenSync } = require('..')

workerpool.worker({ pedersenSync })
