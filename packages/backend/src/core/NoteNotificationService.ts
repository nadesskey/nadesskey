/*
 * SPDX-FileCopyrightText: yukineko and tai-cat
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import * as Redis from 'ioredis';
import type { MiNoteNotification } from '@/models/NoteNotification.js';
import type { MiUser } from '@/models/User.js';
import type { MiNote } from '@/models/Note.js';
import { NotificationService } from '@/core/NotificationService.js';
import { DI } from '@/di-symbols.js';
import type { NoteNotificationsRepository } from '@/models/_.js';
import { bindThis } from '@/decorators.js';
import type { GlobalEvents } from '@/core/GlobalEventService.js';
import type { OnApplicationShutdown } from '@nestjs/common';

import { CacheService } from '@/core/CacheService.js';

@Injectable()
export class NoteNotificationService implements OnApplicationShutdown {
	private targetUsersFetched: boolean;
	private targetUsers: MiNoteNotification[];

	constructor(
		@Inject(DI.redisForSub)
		private redisForSub: Redis.Redis,

		@Inject(DI.noteNotificationsRepository)
		private noteNotificationsRepository: NoteNotificationsRepository,

		private notificationService: NotificationService,
		private cacheService: CacheService,
	) {
		this.targetUsersFetched = false;
		this.targetUsers = [];

		this.redisForSub.on('message', this.onRedisMessage);
	}

	@bindThis
	public onApplicationShutdown(signal?: string | undefined) {
		this.redisForSub.off('message', this.onRedisMessage);
	}

	@bindThis
	private async onRedisMessage(_: string, data: string): Promise<void> {
		const obj = JSON.parse(data);

		if (obj.channel === 'internal') {
			const { type, body } = obj.message as GlobalEvents['internal']['payload'];

			// Don't update cache if it's not fetched from DB yet.
			if (!this.targetUsersFetched) return;

			switch (type) {
				case 'noteNotificationCreated':
					// Add to cache if not exists
					if (!this.targetUsers.some(x => x.id === body.id)) {
						// TODO: typecheck回避（WIP）、きれいに書く
						this.targetUsers.push({ ...body, targetUser: body.targetUser as MiUser, user: body.user as MiUser });
					}
					break;
				case 'noteNotificationDeleted':
					this.targetUsers = this.targetUsers.filter(a => a.id !== body.id);
					break;
				default:
					break;
			}
		}
	}

	@bindThis
	public async sendNotificationToSubscriber(note: MiNote, noteUser: { id: MiUser['id']; username: string; host: string | null; }): Promise<void> {
		if (!['public', 'public_non_ltl', 'home'].includes(note.visibility)) return;

		// pure renote = renote but not quote
		const isPureRenote = note.renoteId != null && note.text == null && note.cw == null && note.replyId == null && (note.fileIds == null || note.fileIds.length === 0);

		const targetUsers = await this.getTargetUsers();
		const matchedTargets = Array.from(new Set(targetUsers.filter(x => x.targetUserId === noteUser.id)));

		for (const target of matchedTargets) {
			let isRenoteMuted = false;
			if (isPureRenote) {
				const userIdsWhoMeMutingRenotes = await this.cacheService.renoteMutingsCache.fetch(target.userId);
				isRenoteMuted = userIdsWhoMeMutingRenotes.has(noteUser.id);
			}

			if (!isRenoteMuted) {
				this.notificationService.createNotification(target.userId, 'note', {
					noteId: note.id,
				}, noteUser.id, note);
			}
		}
	}

	@bindThis
	public async getTargetUsers() {
		if (!this.targetUsersFetched) {
			this.targetUsers = await this.noteNotificationsRepository.find();
			this.targetUsersFetched = true;
		}

		return this.targetUsers;
	}
}
