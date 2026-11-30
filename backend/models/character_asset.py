"""Database model for administrator-registered 3D character assets.

Built-in Unreal Engine MetaHuman guides live in frontend/src/data/productPresets.js.
Uploaded web-renderable 3D models (GLB/glTF, VRM, FBX, OBJ, DAE, PLY, STL) are stored
here so administrators can register, edit, and remove characters without code changes.
"""
from datetime import datetime, timezone
from typing import Any, Optional

from sqlalchemy import Column, DateTime, ForeignKey, JSON
from sqlmodel import Field, SQLModel


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


class CharacterAsset(SQLModel, table=True):
    __tablename__ = "character_asset"

    id: str = Field(primary_key=True, max_length=80)
    name: str = Field(max_length=120)
    summary: str = Field(default="", max_length=2000)
    viewer: str = Field(default="web3d", max_length=32)  # "web3d" | "metahuman-stream"
    format: str = Field(max_length=16)  # glb | gltf | vrm | fbx | obj | dae | ply | stl
    model_file: str = Field(max_length=160)
    extra_files: list[dict[str, Any]] = Field(
        default_factory=list,
        sa_column=Column(JSON, nullable=False),
    )
    thumbnail_file: Optional[str] = Field(default=None, max_length=160)
    up_axis: str = Field(default="auto", max_length=16)  # "auto" | "y" | "z"
    tags: list[str] = Field(
        default_factory=list,
        sa_column=Column(JSON, nullable=False),
    )
    is_public: bool = Field(default=True, index=True)
    created_by: Optional[int] = Field(
        default=None,
        sa_column=Column(ForeignKey("user.id", ondelete="SET NULL"), nullable=True, index=True),
    )
    created_at: datetime = Field(
        default_factory=utc_now,
        sa_type=DateTime(timezone=True),
    )
    updated_at: datetime = Field(
        default_factory=utc_now,
        sa_type=DateTime(timezone=True),
        index=True,
    )
    size_bytes: int = Field(default=0)
