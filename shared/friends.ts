export type Friendship = "none" | "sent" | "received" | "friends";

export type FriendPlayer = {
  id: string;
  name: string;
  rating: number;
  ratingAt?: number | null;
  avatarStyle: number | null;
  avatarPhotoId: string | null;
};

export type FriendPresence = { id: string; online: boolean; playing: boolean; justConnected?: true };

export type FriendHubInvitation = { id: string; hostName: string };
export type FriendHubResponse = { error?: string };

export type FriendsList = {
  friends: (FriendPlayer & FriendPresence)[];
  incoming: FriendPlayer[];
};
