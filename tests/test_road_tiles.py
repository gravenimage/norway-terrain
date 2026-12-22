"""Small synthetic cross-sections. The separate Node audit samples both real routes."""
import struct

import numpy as np
import pytest

pytest.importorskip("triangle")
import road_tiles
import tin_build


def test_stream_vertices_do_not_pull_down_pavement():
    triangles = np.array([[0,1,2], [2,1,3]])
    mat = np.array([3,9],dtype=np.uint8)
    z = np.array([110.,110.,110.,110.])
    faces, materials, shared = tin_build.split_road_water_vertices(
        triangles,mat,z,np.zeros(4,dtype=bool))
    assert set(shared) == {1,2}
    assert not set(faces[0]).intersection(faces[1])
    heights = np.r_[[110.,95.,90.,91.],z[shared]]
    np.testing.assert_allclose(heights[faces[0]],110.)
    np.testing.assert_allclose(heights[faces[1]],[90.,95.,91.])
    assert np.all(materials[2:] == tin_build.MAT_ROAD_BANK)


def slope(pts):
    return pts[:,0]*.04 + pts[:,1]*.5


def way(y, **options):
    x = np.arange(100., 190., 8.)
    return dict(pts=np.column_stack([x,np.full_like(x,y)]),cls=1,**options)


def test_road_cuts_hillside_preserves_grade_and_parallel_carriageway():
    seg = road_tiles.sections([way(100),way(106)],slope)
    xyz, tri, mat = road_tiles.ground_mesh(seg,np.zeros(2),slope,[])
    for row in (100.,106.):
        for x in (116,140,164):
            # Probe actual triangles, including where opposite edges overlap.
            for offset in (-2,0,2):
                p=xyz[tri]
                mask=(mat>0) & (p[:,:,0].min(axis=1)<=x) & (p[:,:,0].max(axis=1)>=x)
                for face in p[mask]:
                    xy=face[:,:2]
                    t=np.linalg.solve(np.vstack([xy.T,np.ones(3)]),[x,row+offset,1])
                    if np.all(t>=-1e-6):
                        assert t@face[:,2] == pytest.approx(x*.04+row*.5,abs=.05)
                        break
                else:
                    pytest.fail("no road face")


def test_saved_trip_inherits_mapped_width(tmp_path, monkeypatch):
    monkeypatch.setattr(road_tiles, "ROOT", tmp_path)
    (tmp_path / "trips.json").write_text('[{"file":"sample.bin"}]')
    road = way(100)
    pts = road["pts"]
    route = np.column_stack([pts, slope(pts), np.arange(len(pts))*8])
    (tmp_path / "sample.bin").write_bytes(bytes(32) + route.astype("<f4").tobytes())
    seg = road_tiles.sections([road], slope)
    through = road_tiles.route_sections(seg, slope)
    np.testing.assert_allclose(through[:,:,7], 5.5)
    xyz, _, _ = road_tiles.ground_mesh(np.concatenate([seg,through]),np.zeros(2),slope,through)
    section = xyz[(xyz[:,0]==140) & (np.abs(xyz[:,1]-100)<=5.5)]
    assert section[:,1].min()==94.5 and section[:,1].max()==105.5
    assert np.ptp(section[:,2]) < .05


def test_overlapping_carriageways_share_bed_across_outer_edges():
    # Six metres between axes, two eleven-metre corridors, three metres
    # difference in raw hillside elevations. Both outer edges must follow
    # the through grade, even though the nearest axis changes at the median.
    seg = road_tiles.sections([way(100),way(106)], slope)
    through = seg[seg[:,0,1]==100]
    xyz, _, _ = road_tiles.ground_mesh(seg, np.zeros(2), slope, through)
    for x in (116,140,164):
        section = xyz[(xyz[:,0]==x) & (xyz[:,1]>=94.5) & (xyz[:,1]<=111.5)]
        assert section[:,1].min()==94.5 and section[:,1].max()==111.5
        np.testing.assert_allclose(section[:,2], 50+x*.04, atol=.05)


@pytest.mark.parametrize("kind", ["bridge","tunnel"])
def test_separate_span_crosses_ground_without_flattening_it(kind):
    def valley(pts):
        return np.where((pts[:,0]>100)&(pts[:,0]<188),10.,60.)
    seg = road_tiles.sections([way(100,**{kind:True})],valley)
    data = road_tiles.build_tile(seg,np.zeros(2),valley)
    magic,n,m = struct.unpack_from('<4sII',data)
    assert magic==b'RDT1'
    xyz=np.frombuffer(data,dtype='<f4',count=3*n,offset=12).reshape(-1,3)
    faces=np.frombuffer(data,dtype='<u4',count=3*m,offset=12+12*n).reshape(-1,3)
    mat=np.frombuffer(data,dtype='u1',offset=12+12*n+12*m)
    assert (mat>5).any() and (mat==0).any()
    assert xyz[faces[mat==0],2].min() == 10
    np.testing.assert_allclose(xyz[faces[mat>5],2],60)
