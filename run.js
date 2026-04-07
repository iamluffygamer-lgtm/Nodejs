const { buildAll } = require('./generator');
const data = require('./data.json');

buildAll(data, './dist');