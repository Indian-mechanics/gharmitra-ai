// Vercel Serverless Function entrypoint wrapping the hardened GharMitra server handler
const { requestHandler } = require('../server');

module.exports = (req, res) => {
  return requestHandler(req, res);
};
