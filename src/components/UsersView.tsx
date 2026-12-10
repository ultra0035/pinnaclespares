import React, { useState, useEffect, useCallback } from 'react';
import { Plus, Edit3, X, Trash2 } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatDate } from '../lib/format';
import { useAuth } from '../context/AuthContext';
import { DeleteConfirmModal } from './DeleteConfirmModal';
import type { StaffUser, UserRole } from '../types';

export function UsersView() {
  const { isOwner, user: currentUser } = useAuth();
  const [users, setUsers] = useState<StaffUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<StaffUser | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<StaffUser | null>(null);

  const [form, setForm] = useState({
    name: '',
    email: '',
    role: 'cashier' as UserRole,
    password: '',
    pin: '',
    active: true,
  });

  const load = useCallback(async () => {
    if (!isOwner) return;
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest<{ users: StaffUser[] }>('/users');
      setUsers(res.users);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load staff accounts.');
    } finally {
      setLoading(false);
    }
  }, [isOwner]);

  useEffect(() => {
    if (!isOwner) return;
    load();
  }, [load, isOwner]);

  if (!isOwner) {
    return null;
  }

  const openAdd = () => {
    setEditing(null);
    setForm({ name: '', email: '', role: 'cashier', password: '', pin: '', active: true });
    setShowModal(true);
  };

  const openEdit = (u: StaffUser) => {
    setEditing(u);
    setForm({
      name: u.name,
      email: u.email,
      role: u.role,
      password: '',
      pin: '',
      active: u.active,
    });
    setShowModal(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      if (editing) {
        await apiRequest(`/users/${editing.id}`, {
          method: 'PUT',
          body: {
            name: form.name,
            email: form.email,
            role: form.role,
            password: form.password || undefined,
            pin: form.pin || undefined,
            active: form.active,
          },
        });
      } else {
        await apiRequest('/users', {
          method: 'POST',
          body: {
            name: form.name,
            email: form.email,
            role: form.role,
            password: form.password,
            pin: form.pin || undefined,
          },
        });
      }
      setShowModal(false);
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not save user.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 tracking-tight">Users & Roles</h1>
          <p className="text-sm text-gray-500 mt-0.5">
            Manage staff logins, role permissions, and manager discount approval PINs.
          </p>
        </div>
        <button
          type="button"
          onClick={openAdd}
          className="min-h-[44px] px-4 py-2 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-medium flex items-center gap-2 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>Add staff</span>
        </button>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800">{error}</div>
      )}

      <div className="bg-white rounded-xl border border-[#DDE3DC] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-200 bg-gray-50/70 text-left text-xs text-gray-500">
                <th className="py-3 px-4 font-medium">Name</th>
                <th className="py-3 px-4 font-medium">Email</th>
                <th className="py-3 px-4 font-medium">Role</th>
                <th className="py-3 px-4 font-medium">Manager PIN</th>
                <th className="py-3 px-4 font-medium">Status</th>
                <th className="py-3 px-4 font-medium">Added</th>
                <th className="py-3 px-4 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-gray-400">
                    Loading users...
                  </td>
                </tr>
              ) : (
                users.map((u) => (
                  <tr key={u.id} className="hover:bg-[#F4F6F3]/60">
                    <td className="py-3 px-4 font-semibold text-gray-900">{u.name}</td>
                    <td className="py-3 px-4 font-mono text-xs text-gray-700">{u.email}</td>
                    <td className="py-3 px-4 capitalize font-medium text-gray-800">{u.role}</td>
                    <td className="py-3 px-4 text-xs text-gray-600">
                      {u.role === 'cashier' ? 'Not applicable' : u.has_pin ? 'Configured' : 'Not set'}
                    </td>
                    <td className="py-3 px-4 text-xs font-medium">
                      <span className={u.active ? 'text-emerald-700' : 'text-red-700'}>
                        {u.active ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-xs text-gray-500">{formatDate(u.created_at)}</td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEdit(u)}
                          className="min-h-[36px] px-3 py-1.5 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-xs font-medium text-gray-800 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>Edit</span>
                        </button>
                        {u.id !== currentUser?.id && (
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(u)}
                            className="min-h-[36px] px-2.5 py-1.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-xs font-medium text-red-700 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Delete</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-[#DDE3DC] w-full max-w-md p-6">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-gray-900">
                {editing ? `Edit ${editing.name}` : 'Add staff member'}
              </h3>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="p-1 text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSubmit} className="mt-4 space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Full name *</label>
                <input
                  type="text"
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Email *</label>
                <input
                  type="email"
                  required
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Role *</label>
                <select
                  value={form.role}
                  onChange={(e) => setForm({ ...form, role: e.target.value as UserRole })}
                  className="w-full h-11 px-3 rounded-lg border border-gray-300 bg-white text-sm"
                >
                  <option value="cashier">Cashier</option>
                  <option value="manager">Manager</option>
                  <option value="owner">Owner</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">
                  Password {editing ? '(leave blank to keep current)' : '*'}
                </label>
                <input
                  type="password"
                  required={!editing}
                  minLength={4}
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                  className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm"
                />
              </div>
              {(form.role === 'manager' || form.role === 'owner') && (
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">
                    Discount approval PIN (4–8 digits{editing ? ', leave blank to keep current' : ''})
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    value={form.pin}
                    onChange={(e) => setForm({ ...form, pin: e.target.value })}
                    placeholder="e.g. 1234"
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 font-mono text-sm"
                  />
                </div>
              )}
              {editing && (
                <label className="inline-flex items-center gap-2 text-sm text-gray-800 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={form.active}
                    onChange={(e) => setForm({ ...form, active: e.target.checked })}
                    className="w-4 h-4 accent-[#0F766E]"
                  />
                  <span>Active account</span>
                </label>
              )}

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="min-h-[44px] px-4 rounded-lg border border-gray-300 text-sm font-medium text-gray-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="min-h-[44px] px-5 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-medium cursor-pointer disabled:opacity-50"
                >
                  {saving ? 'Saving...' : 'Save staff'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {deleteTarget && (
        <DeleteConfirmModal
          title="Delete Staff User"
          targetName={`${deleteTarget.name} (${deleteTarget.email})`}
          warningText="Deletes this staff user. Historical sales and stock movements will be reassigned to your owner account."
          endpoint={`/users/${deleteTarget.id}`}
          onClose={() => setDeleteTarget(null)}
          onDeleted={async () => {
            setDeleteTarget(null);
            await load();
          }}
        />
      )}
    </div>
  );
}
