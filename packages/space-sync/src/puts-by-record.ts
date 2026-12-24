import type { RecordDelete, RecordWrite } from "./types.js";

const recordKeyOf = ({ collection, rkey }: RecordDelete): string => {
	return `${collection}/${rkey}`;
};

export class PutsByRecord {
	private readonly puts = new Set<RecordWrite>();
	private readonly byRecord = new Map<string, RecordWrite[]>();

	add(put: RecordWrite): void {
		const key = recordKeyOf(put);
		const earlier = this.byRecord.get(key);

		this.puts.add(put);

		if (earlier) earlier.push(put);
		else this.byRecord.set(key, [put]);
	}

	undo(record: RecordDelete): void {
		const key = recordKeyOf(record);

		for (const put of this.byRecord.get(key) ?? []) this.puts.delete(put);

		this.byRecord.delete(key);
	}

	list(): RecordWrite[] {
		return [...this.puts];
	}
}
