'use strict';
// AWS SDK v3: já vem nos runtimes Node.js 18+ da Lambda; o aws-sdk v2 não tem mais suporte.
const {SNSClient, PublishCommand} = require('@aws-sdk/client-sns');

function buildSNS() {
    return new SNSClient({});
}

async function publishSnsMessage(payload, topicArn) {
    const sns = buildSNS();

    const params = {
        Message: JSON.stringify(payload),
        TopicArn: topicArn,
    };
    await sns.send(new PublishCommand(params));
}

module.exports = {publishSnsMessage};
