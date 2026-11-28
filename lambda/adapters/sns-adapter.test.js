const {SNSClient, PublishCommand} = require('@aws-sdk/client-sns');
const {publishSnsMessage} = require('./sns-adapter');

jest.mock('@aws-sdk/client-sns', () => ({
    SNSClient: jest.fn(),
    PublishCommand: jest.fn((input) => ({input})),
}));

describe('sns-adapter.js', () => {
    describe('publishSnsMessage', () => {
        const mockPayload = {message: 'Hello, world!'};
        const mockTopicArn = 'arn:aws:sns:us-east-1:123456789012:MyTopic';

        afterEach(() => {
            jest.clearAllMocks();
        });

        it('should publish a message to SNS with the given payload and topicArn', async () => {
            const send = jest.fn().mockResolvedValue({MessageId: '1'});
            SNSClient.mockImplementation(() => ({send}));

            await publishSnsMessage(mockPayload, mockTopicArn);

            expect(PublishCommand).toHaveBeenCalledWith({
                Message: JSON.stringify(mockPayload),
                TopicArn: mockTopicArn,
            });
            expect(send).toHaveBeenCalledWith({
                input: {Message: JSON.stringify(mockPayload), TopicArn: mockTopicArn},
            });
        });

        it('should throw an error if publish to SNS fails', async () => {
            const send = jest.fn().mockRejectedValue(new Error('Failed to publish message to SNS'));
            SNSClient.mockImplementation(() => ({send}));

            await expect(publishSnsMessage('error', mockTopicArn)).rejects.toThrow(
                new Error('Failed to publish message to SNS'),
            );
        });
    });
});
