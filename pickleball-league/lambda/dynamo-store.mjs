// DynamoDB single-table store for DinkLeague.
// Every league item shares one partition ("LEAGUE") and is keyed by an sk prefix
// (LEAGUE, PLAYER#id, TEAM#id, WEEK#01, MATCH#01#id). One Query rebuilds app state.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, QueryCommand, PutCommand, DeleteCommand, BatchWriteCommand } from '@aws-sdk/lib-dynamodb';

const PARTITION = 'LEAGUE';
const MAX_BATCH = 25;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class DynamoStore {
  constructor({ tableName, client } = {}) {
    if (!tableName) throw new Error('DynamoStore requires a tableName.');
    this.kind = 'dynamodb';
    this.tableName = tableName;
    this.doc = DynamoDBDocumentClient.from(client || new DynamoDBClient({}), {
      marshallOptions: { removeUndefinedValues: true },
    });
  }

  async list() {
    const items = [];
    let ExclusiveStartKey;
    do {
      const out = await this.doc.send(new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': PARTITION },
        ConsistentRead: true,
        ExclusiveStartKey,
      }));
      for (const item of out.Items || []) {
        const { pk, ...rest } = item;
        items.push(rest);
      }
      ExclusiveStartKey = out.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return items;
  }

  async put(item) {
    if (!item || !item.sk) throw new Error('DynamoStore.put requires an item with an sk.');
    await this.doc.send(new PutCommand({
      TableName: this.tableName,
      Item: { ...item, pk: PARTITION },
    }));
  }

  async delete(sk) {
    if (!sk) throw new Error('DynamoStore.delete requires an sk.');
    await this.doc.send(new DeleteCommand({
      TableName: this.tableName,
      Key: { pk: PARTITION, sk },
    }));
  }

  async batch(puts = [], deleteSks = []) {
    const requests = [
      ...puts.map((item) => ({ PutRequest: { Item: { ...item, pk: PARTITION } } })),
      ...deleteSks.map((sk) => ({ DeleteRequest: { Key: { pk: PARTITION, sk } } })),
    ];
    if (!requests.length) return;
    for (let i = 0; i < requests.length; i += MAX_BATCH) {
      let pending = requests.slice(i, i + MAX_BATCH);
      for (let attempt = 0; pending.length && attempt < 6; attempt += 1) {
        const out = await this.doc.send(new BatchWriteCommand({
          RequestItems: { [this.tableName]: pending },
        }));
        pending = out.UnprocessedItems?.[this.tableName] || [];
        if (pending.length) await sleep(40 * 2 ** attempt);
      }
      if (pending.length) throw new Error('DynamoDB did not process every batch item after retries.');
    }
  }
}
